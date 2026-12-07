// Beheert alle verbindingen van dit apparaat: handmatig (QR/code) en automatisch
// (via een optioneel doorgeefluik).

import { Session } from '../core/sync.js';
import { Link } from './link.js';
import { RelayClient } from './relay.js';
import { encodeCode, decodeCode } from './codec.js';
import { randomBytes, deriveKey, sha256, concatBytes, utf8 } from '../core/crypto.js';

const STUN = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];

function cmpBytes(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

async function sasMaterial(secret, fpA, fpB) {
  const [x, y] = cmpBytes(fpA.bytes, fpB.bytes) <= 0 ? [fpA, fpB] : [fpB, fpA];
  return sha256(concatBytes(utf8('notitiekluis-sas'), secret, x.bytes, y.bytes));
}

export class SyncManager extends EventTarget {
  constructor(repo, { getSettings }) {
    super();
    this.repo = repo;
    this.getSettings = getSettings;
    this.sessions = new Set();
    this.relay = null;
    this.relayStatus = 'uit';
    this._relayLinks = new Map();
    this._announceTimer = null;
    repo.addEventListener('vault', () => this.restartRelay());
  }

  _emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  iceServers() {
    return this.getSettings().stun === false ? [] : STUN;
  }

  /** Apparaten waarmee nu een live verbinding is. */
  connectedPeers() {
    const out = new Map();
    for (const s of this.sessions) {
      if (s.peer && s.peerAuthed && s.state !== 'closed') out.set(s.peer.id, s.peer);
    }
    return [...out.values()];
  }

  isConnected(deviceId) {
    return this.connectedPeers().some((p) => p.id === deviceId);
  }

  _attach(link, opts) {
    const session = new Session({ repo: this.repo, pipe: link, ...opts });
    this.sessions.add(session);
    const changed = () => this._emit('status', {});
    session.addEventListener('state', changed);
    session.addEventListener('synced', (e) => this._emit('synced', { ...e.detail, session }));
    session.addEventListener('update', (e) => this._emit('update', { ...e.detail, session }));
    session.addEventListener('error', (e) => this._emit('session-error', { ...e.detail, session }));
    session.addEventListener('closed', () => {
      this.sessions.delete(session);
      changed();
    });
    changed();
    return session;
  }

  // ---------- Handmatig koppelen/synchroniseren met een code ----------

  /**
   * Stap 1 op apparaat A: maak een code om te tonen.
   * Geeft { code, connect(answerText) -> Promise<Session>, cancel() }.
   */
  async createOffer() {
    const link = new Link({ iceServers: this.iceServers() });
    const secret = randomBytes(16);
    const fields = await link.offer();
    const code = encodeCode({ kind: 'offer', secret, ...fields });
    return {
      code,
      link,
      connect: async (answerText) => {
        const ans = decodeCode(answerText);
        if (ans.kind !== 'answer') throw new Error('Dit is geen antwoordcode. Scan de code die het andere apparaat toont ná het scannen.');
        await link.accept(ans);
        // Sleutels vooraf berekenen, zodat we klaar staan zodra de verbinding open is.
        const key = await deriveKey(secret, 'pair');
        const material = await sasMaterial(secret, link.localFp, ans.fp);
        await link.waitOpen();
        return this._attach(link, { key, allowPair: true, sasMaterial: material });
      },
      cancel: () => link.close(),
    };
  }

  /**
   * Stap 2 op apparaat B: verwerk de code van A.
   * Geeft { code (antwoord om te tonen), session: Promise<Session>, cancel() }.
   */
  async answerOffer(offerText) {
    const offer = decodeCode(offerText);
    if (offer.kind !== 'offer' || !offer.secret) throw new Error('Dit is een antwoordcode. Scan de code van het andere apparaat (de eerste code).');
    const link = new Link({ iceServers: this.iceServers() });
    const fields = await link.answer(offer);
    const code = encodeCode({ kind: 'answer', ...fields });
    const key = await deriveKey(offer.secret, 'pair');
    const material = await sasMaterial(offer.secret, link.localFp, offer.fp);
    const session = (async () => {
      await link.waitOpen(5 * 60 * 1000);
      return this._attach(link, { key, allowPair: true, sasMaterial: material });
    })();
    return { code, session, cancel: () => link.close() };
  }

  // ---------- Automatisch via doorgeefluik ----------

  restartRelay() {
    this.stopRelay();
    const s = this.getSettings();
    if (s.relayOn && s.relayUrl) this.startRelay(s.relayUrl);
  }

  startRelay(url) {
    this.stopRelay();
    const relay = new RelayClient({ url, room: this.repo.roomId, me: this.repo.device.id, key: this.repo.vaultKey });
    this.relay = relay;
    this.relayStatus = 'verbinden';
    relay.addEventListener('status', (e) => {
      this.relayStatus = e.detail.connected ? 'verbonden' : 'verbinden';
      this._emit('status', {});
    });
    relay.addEventListener('signal', (e) => this._onSignal(e.detail).catch((err) => console.warn('relay', err)));
    relay.start();
    this._announceTimer = setInterval(() => this._announce(), 30000);
    this._emit('status', {});
  }

  stopRelay() {
    clearInterval(this._announceTimer);
    this.relay?.stop();
    this.relay = null;
    this.relayStatus = 'uit';
    for (const l of this._relayLinks.values()) if (!l.isOpen) l.close();
    this._relayLinks.clear();
    this._emit('status', {});
  }

  _announce() {
    if (!this.relay?.connected) return;
    const others = this.repo.activeDevices().filter((d) => d.deviceId !== this.repo.device.id);
    if (others.some((d) => !this.isConnected(d.deviceId))) this.relay.send(null, { t: 'here' }).catch(() => {});
  }

  async _onSignal({ from, msg }) {
    const relay = this.relay;
    if (!relay) return;
    if (this.isConnected(from)) return;
    if (msg.t === 'here') {
      if (this.repo.device.id < from) {
        // Wij beginnen (laagste id), om dubbele verbindingen te voorkomen.
        const pending = this._relayLinks.get(from);
        if (pending && !pending.closed) return;
        const link = new Link({ iceServers: this.iceServers(), gatherMs: 1500 });
        this._relayLinks.set(from, link);
        const fields = await link.offer();
        await relay.send(from, { t: 'offer', code: encodeCode({ kind: 'offer', ...fields }) });
        this._waitRelayLink(from, link);
      } else {
        await relay.send(from, { t: 'here' });
      }
    } else if (msg.t === 'offer') {
      this._relayLinks.get(from)?.close();
      const link = new Link({ iceServers: this.iceServers(), gatherMs: 1500 });
      this._relayLinks.set(from, link);
      const fields = await link.answer(decodeCode(msg.code));
      await relay.send(from, { t: 'answer', code: encodeCode({ kind: 'answer', ...fields }) });
      this._waitRelayLink(from, link);
    } else if (msg.t === 'answer') {
      const link = this._relayLinks.get(from);
      if (link && !link.closed) await link.accept(decodeCode(msg.code));
    }
  }

  async _waitRelayLink(from, link) {
    try {
      await link.waitOpen(30000);
    } catch {
      if (this._relayLinks.get(from) === link) this._relayLinks.delete(from);
      link.close();
      return;
    }
    if (this._relayLinks.get(from) === link) this._relayLinks.delete(from);
    const session = this._attach(link, { key: this.repo.vaultKey, allowPair: false, label: 'relay' });
    await session.start();
  }

  closeAll() {
    for (const s of this.sessions) s.close('Afgesloten');
  }
}
