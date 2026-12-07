// Synchronisatie-sessie tussen twee apparaten over een versleuteld kanaal.
//
// Het kanaal ("pipe") is los van WebRTC, zodat dit ook in tests werkt:
//   pipe.send(Uint8Array), pipe.close(), en de sessie zet pipe.onmessage / pipe.onclose.
//
// Verloop:
//   1. hello  – beide kanten stellen zich voor (apparaat, kluis-id, willekeurige nonce)
//   2a. zelfde kluis  -> auth: elk apparaat tekent de nonce van de ander met zijn
//       apparaatsleutel. Ingetrokken of onbekende apparaten worden geweigerd.
//   2b. andere kluis  -> koppelen: beide schermen tonen 4 controle-emoji; pas als
//       de gebruiker op beide apparaten bevestigt, krijgt het nieuwe apparaat de
//       kluissleutel. De grootste groep is de "gastheer".
//   3. sum   – overzicht {docId: rev}; elk stuurt wat de ander mist of anders heeft
//   4. docs/ack – documenten + bevestiging (zo weten we wat de ander heeft)
//   5. live  – daarna gaan wijzigingen direct over en weer zolang de verbinding open is.

import { encryptJson, decryptJson, randomId, sign, verify, sasFromBytes } from './crypto.js';
import { computeRev } from './merge.js';
import { deviceDocId } from './repo.js';

const PROTO = 1;
const BATCH = 100;

const authText = (nonce, signer, verifier, vid) => `notitiekluis-auth|${nonce}|${signer}|${verifier}|${vid}`;

function biggerGroup(a, b, aVid, bVid) {
  if (a.devices !== b.devices) return a.devices > b.devices;
  if (a.notes !== b.notes) return a.notes > b.notes;
  return aVid > bVid;
}

export class Session extends EventTarget {
  /**
   * @param {object} o
   * @param {import('./repo.js').Repo} o.repo
   * @param {object} o.pipe
   * @param {CryptoKey} o.key  sessiesleutel
   * @param {boolean} [o.allowPair] koppelen met een andere kluis toestaan
   * @param {Uint8Array} [o.sasMaterial] bytes voor de controle-emoji
   */
  constructor({ repo, pipe, key, allowPair = false, sasMaterial = null, label = '' }) {
    super();
    this.id = `s-${randomId(4)}`;
    this.repo = repo;
    this.pipe = pipe;
    this.key = key;
    this.allowPair = allowPair;
    this.sasMaterial = sasMaterial;
    this.label = label;
    this.state = 'connecting';
    this.nonce = randomId(16);
    this.peer = null;
    this.peerAuthed = false;
    this.localSas = false;
    this.remoteSas = false;
    this.stats = { received: 0, sent: 0 };
    this._queue = Promise.resolve();
    this._pending = new Map();
    this._flushTimer = null;
    this._onChange = (e) => this._forward(e.detail);
    // Berichten pas verwerken na start(), als alle luisteraars (bijv. het
    // koppelscherm) klaar staan. Eerdere berichten worden bewaard, niet weggegooid.
    this._started = false;
    this._early = [];
    pipe.onmessage = (bytes) => {
      if (!this._started) this._early.push(bytes);
      else this._enqueue(bytes);
    };
    pipe.onclose = () => this._closed('Verbinding verbroken');
  }

  _emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  _setState(s) {
    this.state = s;
    this._emit('state', { state: s });
  }

  _enqueue(bytes) {
    this._queue = this._queue.then(() => this._receive(bytes)).catch((err) => this._fail(err.message || String(err)));
  }

  async start() {
    if (this._started) return;
    this._started = true;
    for (const b of this._early.splice(0)) this._enqueue(b);
    const { device } = this.repo;
    await this._send({
      t: 'hello', proto: PROTO, id: device.id, name: device.name, platform: device.platform,
      vid: this.repo.vaultId, size: this.repo.vaultSize(), nonce: this.nonce,
    });
  }

  async _send(msg) {
    if (this.state === 'closed') return;
    const data = await encryptJson(this.key, msg);
    await this.pipe.send(data);
  }

  async _receive(bytes) {
    if (this.state === 'closed') return;
    let msg;
    try {
      msg = await decryptJson(this.key, bytes);
    } catch {
      throw new Error('Kon bericht niet ontsleutelen (verkeerde sleutel?)');
    }
    const h = this[`_on_${msg.t}`];
    if (!h) return;
    await h.call(this, msg);
  }

  // ---------- Handdruk ----------

  async _on_hello(m) {
    if (this.peer) return;
    if (m.proto !== PROTO) throw new Error('Het andere apparaat gebruikt een andere versie van de app. Werk beide bij.');
    if (m.id === this.repo.device.id) throw new Error('Dit is hetzelfde apparaat.');
    this.peer = { id: m.id, name: m.name, platform: m.platform, vid: m.vid, size: m.size, nonce: m.nonce };
    this._emit('peer', { peer: this.peer });
    if (m.vid === this.repo.vaultId) {
      this.mode = 'sync';
      this._setState('auth');
      const record = this.repo.deviceById(this.repo.device.id) || {
        kind: 'device', deviceId: this.repo.device.id, pub: this.repo.keys.pub,
      };
      const sig = await sign(this.repo.keys.privateKey, authText(m.nonce, this.repo.device.id, m.id, this.repo.vaultId));
      await this._send({ t: 'auth', sig, record });
    } else if (this.allowPair) {
      this.mode = 'pair';
      this.role = biggerGroup(this.repo.vaultSize(), m.size, this.repo.vaultId, m.vid) ? 'host' : 'joiner';
      this._setState('pairing');
      this._emit('sas', {
        emojis: sasFromBytes(this.sasMaterial || new Uint8Array(3)),
        role: this.role,
        peer: this.peer,
      });
    } else {
      throw new Error('Dit apparaat hoort bij een andere kluis. Koppel het eerst met een code.');
    }
  }

  async _on_auth(m) {
    if (this.mode !== 'sync' || !this.peer) throw new Error('Onverwacht bericht');
    const rec = m.record;
    if (!rec || rec.deviceId !== this.peer.id) throw new Error('Apparaatgegevens kloppen niet');
    const trust = await this.repo.trustDevice(rec);
    if (!trust.ok) {
      throw new Error(trust.reason === 'ingetrokken'
        ? 'Dit apparaat is uit je kluis verwijderd en mag niet meer synchroniseren.'
        : `Apparaat niet vertrouwd (${trust.reason}).`);
    }
    const ok = await verify(trust.record.pub, authText(this.nonce, this.peer.id, this.repo.device.id, this.repo.vaultId), m.sig);
    if (!ok) throw new Error('Handtekening van het andere apparaat klopt niet.');
    await this._authenticated();
  }

  /** Lokale bevestiging van de controle-emoji. */
  async confirmSas(ok) {
    if (this.mode !== 'pair') return;
    await this._send({ t: 'sas', ok: !!ok });
    if (!ok) {
      this.close('Koppeling afgebroken');
      return;
    }
    this.localSas = true;
    await this._maybePair();
  }

  async _on_sas(m) {
    if (this.mode !== 'pair') throw new Error('Onverwacht bericht');
    if (!m.ok) throw new Error('Het andere apparaat heeft de koppeling afgebroken.');
    this.remoteSas = true;
    this._emit('remote-sas', {});
    await this._maybePair();
  }

  async _maybePair() {
    if (!this.localSas || !this.remoteSas || this._pairSent) return;
    this._pairSent = true;
    if (this.role === 'joiner') {
      const { id, name, platform } = this.repo.device;
      await this._send({ t: 'join', device: { deviceId: id, name, platform, pub: this.repo.keys.pub } });
    }
  }

  async _on_join(m) {
    if (this.mode !== 'pair' || this.role !== 'host' || !this.localSas || !this.remoteSas) throw new Error('Onverwacht bericht');
    if (m.device?.deviceId !== this.peer.id) throw new Error('Apparaatgegevens kloppen niet');
    await this.repo.endorseDevice(m.device);
    await this._send({ t: 'welcome', vault: { key: this.repo.vault.key, name: this.repo.vault.name } });
    this._emit('paired', { role: 'host' });
    await this._authenticated();
  }

  async _on_welcome(m) {
    if (this.mode !== 'pair' || this.role !== 'joiner' || !this.localSas || !this.remoteSas) throw new Error('Onverwacht bericht');
    await this.repo.adoptVault(m.vault);
    this._emit('paired', { role: 'joiner' });
    await this._authenticated();
  }

  async _authenticated() {
    if (this.peerAuthed) return;
    this.peerAuthed = true;
    this.repo.addEventListener('change', this._onChange);
    this._setState('syncing');
    await this._send({ t: 'sum', docs: this.repo.summary() });
  }

  // ---------- Synchroniseren ----------

  async _on_sum(m) {
    if (!this.peerAuthed) throw new Error('Niet geauthenticeerd');
    const theirs = m.docs || {};
    this.repo.setPeerSummary(this.peer.id, theirs);
    const diff = [...this.repo.docs.values()].filter((d) => theirs[d.id] !== d.rev);
    for (let i = 0; i < diff.length; i += BATCH) {
      const docs = diff.slice(i, i + BATCH);
      this.stats.sent += docs.length;
      await this._send({ t: 'docs', docs });
    }
    await this._send({ t: 'synced' });
  }

  async _on_docs(m) {
    if (!this.peerAuthed) throw new Error('Niet geauthenticeerd');
    const ack = {};
    const back = [];
    for (const d of m.docs || []) {
      const before = this.repo.get(d.id)?.rev;
      const merged = await this.repo.applyRemote(d, this.id);
      if (!merged) continue;
      const incomingRev = computeRev(d);
      this.repo.notePeerHas(this.peer.id, d.id, incomingRev);
      if (merged.rev !== before) this.stats.received++;
      ack[d.id] = merged.rev;
      if (merged.rev !== incomingRev) back.push(merged);
    }
    await this.repo._saveClock();
    await this._send({ t: 'ack', revs: ack });
    if (back.length) await this._send({ t: 'docs', docs: back });
    if (this.state === 'live') this._emit('update', { stats: this.stats });
  }

  async _on_ack(m) {
    for (const [id, rev] of Object.entries(m.revs || {})) {
      if (this.repo.get(id)?.rev === rev) this.repo.notePeerHas(this.peer.id, id, rev);
    }
  }

  async _on_synced() {
    if (!this.peerAuthed) throw new Error('Niet geauthenticeerd');
    this.repo.markSynced(this.peer.id);
    this._setState('live');
    this._emit('synced', { stats: { ...this.stats }, peer: this.peer });
  }

  async _on_bye(m) {
    this._closed(m.reason || 'Het andere apparaat heeft de verbinding gesloten');
  }

  /** Lokale wijzigingen direct doorsturen. */
  _forward({ doc, origin }) {
    if (!this.peerAuthed || this.state === 'closed' || origin === this.id) return;
    if (this.repo.peers[this.peer.id]?.known?.[doc.id] === doc.rev) return;
    this._pending.set(doc.id, doc);
    clearTimeout(this._flushTimer);
    this._flushTimer = setTimeout(() => {
      const docs = [...this._pending.values()];
      this._pending.clear();
      this.stats.sent += docs.length;
      this._send({ t: 'docs', docs }).catch((e) => this._fail(e.message));
    }, 60);
  }

  // ---------- Afsluiten ----------

  _fail(reason) {
    this._emit('error', { message: reason });
    this.close(reason);
  }

  close(reason = 'Gesloten') {
    if (this.state === 'closed') return;
    this._send({ t: 'bye', reason }).catch(() => {}).finally(() => {
      setTimeout(() => {
        try { this.pipe.close(); } catch { /* al dicht */ }
      }, 100);
    });
    this._closed(reason);
  }

  _closed(reason) {
    if (this.state === 'closed') return;
    clearTimeout(this._flushTimer);
    this.repo.removeEventListener('change', this._onChange);
    this.state = 'closed';
    if (this.peer && this.peerAuthed) this.repo.flush().catch(() => {});
    this._emit('state', { state: 'closed' });
    this._emit('closed', { reason });
  }
}

export { deviceDocId };
