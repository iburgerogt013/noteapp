// De "kluis" op dit apparaat: notities, gekoppelde apparaten en wat we weten
// over welke versies de andere apparaten al hebben.

import { createClock } from './hlc.js';
import { mergeDocs, localEdit, conflictCopy, withRev } from './merge.js';
import {
  randomId, randomBytes, b64url, fromB64url, sha256, toHex, concatBytes, utf8,
  generateDeviceKeys, sign, verify, pubFingerprint, deriveKey,
} from './crypto.js';

const HISTORY_GAP_MS = 3 * 60 * 1000;
const HISTORY_MAX = 50;

export const deviceDocId = (id) => `device:${id}`;
const endorseText = (id, pub) => `notitiekluis-endorse|${id}|${pubFingerprint(pub)}`;

export function extractTags(text) {
  const tags = new Set();
  const re = /(^|[\s(])#([\p{L}\p{N}_-]{2,40})/gu;
  let m;
  while ((m = re.exec(text || ''))) tags.add(m[2].toLowerCase());
  return [...tags];
}

export function noteTitle(doc) {
  if (doc.title && doc.title.trim()) return doc.title.trim();
  const first = (doc.body || '').split('\n').find((l) => l.trim());
  return first ? first.replace(/^[#>*\-\s[\]x]+/i, '').slice(0, 80) || 'Naamloze notitie' : 'Naamloze notitie';
}

export class Repo extends EventTarget {
  constructor(backend) {
    super();
    this.backend = backend;
    this.docs = new Map();
    this.peers = {};
    this._peerSaveTimer = null;
    this._lastHistory = new Map();
  }

  static async open(backend, opts = {}) {
    const repo = new Repo(backend);
    await repo._init(opts);
    return repo;
  }

  async _init({ deviceName = 'Mijn apparaat', platform = 'onbekend' } = {}) {
    const b = this.backend;
    this.device = await b.get('meta', 'device');
    this.isNew = !this.device;
    if (!this.device) {
      this.device = { id: randomId(8), name: deviceName, platform, createdAt: Date.now() };
      await b.put('meta', this.device, 'device');
    }
    this.keys = await b.get('meta', 'keys');
    if (!this.keys) {
      this.keys = await generateDeviceKeys();
      await b.put('meta', this.keys, 'keys');
    }
    this.clock = createClock(this.device.id, (await b.get('meta', 'clock')) || undefined);
    let vault = await b.get('meta', 'vault');
    if (!vault) {
      vault = { key: b64url(randomBytes(32)), name: 'Mijn notities', createdAt: Date.now() };
      await b.put('meta', vault, 'vault');
    }
    await this._setVault(vault);
    for (const d of await b.all('docs')) this.docs.set(d.id, d);
    this.peers = (await b.get('meta', 'peers')) || {};
    if (!this.docs.has(deviceDocId(this.device.id))) await this._writeOwnDeviceDoc();
  }

  async _setVault(vault) {
    this.vault = vault;
    const raw = fromB64url(vault.key);
    this.vaultId = toHex(await sha256(concatBytes(utf8('notitiekluis-vault-id'), raw))).slice(0, 16);
    this.vaultKey = await deriveKey(raw, 'vault');
    this.roomId = toHex(await sha256(concatBytes(utf8('notitiekluis-room'), raw))).slice(0, 32);
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  async _saveClock() {
    await this.backend.put('meta', this.clock.state(), 'clock');
  }

  // ---------- Lage-niveau opslag ----------

  async _store(doc, origin) {
    this.docs.set(doc.id, doc);
    await this.backend.put('docs', doc);
    this._emit('change', { doc, origin });
  }

  /** Lokale wijziging: nieuwe tijd, versievector ophogen. */
  async _localWrite(doc) {
    const out = localEdit(doc, this.device.id, this.clock.tick());
    await this._store(out, 'local');
    await this._saveClock();
    return out;
  }

  /** Document van een ander apparaat verwerken. */
  async applyRemote(doc, origin = 'remote') {
    if (!doc || typeof doc.id !== 'string' || !['note', 'device'].includes(doc.kind) || !doc.vv || !doc.hlc) {
      return null;
    }
    const local = this.docs.get(doc.id);
    if (doc.kind === 'device' && local && pubFingerprint(local.pub) !== pubFingerprint(doc.pub)) {
      // De sleutel van een apparaat mag nooit stilletjes veranderen.
      return local;
    }
    this.clock.observe(doc.hlc);
    const incoming = withRev({ ...doc });
    const merged = mergeDocs(local, incoming);
    if (!local || merged.rev !== local.rev) {
      if (local && local.kind === 'note' && merged.body !== local.body) this._snapshot(local, true);
      await this._store(merged, origin);
    }
    // Los van elkaar bewerkt? Bewaar de "verliezer" als conflictkopie.
    const copy = conflictCopy(local, incoming);
    if (copy) {
      const existing = this.docs.get(copy.id);
      const m = mergeDocs(existing, copy);
      if (!existing || m.rev !== existing.rev) await this._store(m, 'conflict');
    }
    return merged;
  }

  summary() {
    const out = {};
    for (const [id, d] of this.docs) out[id] = d.rev;
    return out;
  }

  // ---------- Notities ----------

  notes({ deleted = false } = {}) {
    return [...this.docs.values()]
      .filter((d) => d.kind === 'note' && !d.purged && !!d.deleted === deleted)
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (a.hlc < b.hlc ? 1 : -1));
  }

  get(id) {
    return this.docs.get(id);
  }

  /** Conflictkopieën van een notitie die nog niet zijn opgeruimd. */
  conflictsOf(doc) {
    return [...this.docs.values()].filter((d) => d.kind === 'note' && d.conflictOf === doc.id && !d.deleted);
  }

  async createNote({ title = '', body = '' } = {}) {
    return this._localWrite({
      id: randomId(10), kind: 'note', title, body, pinned: false, deleted: false,
      createdAt: Date.now(), vv: {},
    });
  }

  async updateNote(id, patch) {
    const doc = this.docs.get(id);
    if (!doc) return null;
    const changed = Object.keys(patch).some((k) => JSON.stringify(doc[k] ?? null) !== JSON.stringify(patch[k] ?? null));
    if (!changed) return doc;
    if ('body' in patch || 'title' in patch) this._snapshot(doc);
    return this._localWrite({ ...doc, ...patch });
  }

  trashNote(id) {
    return this.updateNote(id, { deleted: true, trashedAt: Date.now() });
  }

  restoreNote(id) {
    return this.updateNote(id, { deleted: false, trashedAt: null });
  }

  async purgeNote(id) {
    await this.backend.delWhere('history', 'noteId', id);
    return this.updateNote(id, { deleted: true, purged: true, title: '', body: '' });
  }

  /**
   * Conflictkopie afhandelen.
   *   'theirs' – de tekst van de kopie wordt de notitie
   *   'both'   – de tekst van de kopie wordt onder de notitie geplakt
   *   'dismiss'– de kopie gaat naar de prullenbak
   * In alle gevallen verdwijnt de kopie daarna in de prullenbak (terug te halen).
   */
  async resolveConflict(copyId, action) {
    const c = this.docs.get(copyId);
    if (!c?.conflictOf) return null;
    const orig = this.docs.get(c.conflictOf);
    if (orig) {
      if (action === 'theirs') {
        await this.updateNote(orig.id, { title: c.title || orig.title, body: c.body || '', deleted: false, purged: false });
      } else if (action === 'both') {
        const extra = `${c.title && c.title !== orig.title ? `${c.title}\n\n` : ''}${c.body || ''}`;
        await this.updateNote(orig.id, { body: `${orig.body || ''}\n\n---\n\n${extra}`, deleted: false, purged: false });
      }
    }
    await this.trashNote(copyId);
    return this.docs.get(c.conflictOf);
  }

  // ---------- Versiegeschiedenis (alleen lokaal) ----------

  _snapshot(doc, force = false) {
    if (!doc || doc.kind !== 'note' || (!doc.body && !doc.title)) return;
    const last = this._lastHistory.get(doc.id) || 0;
    if (!force && Date.now() - last < HISTORY_GAP_MS) return;
    this._lastHistory.set(doc.id, Date.now());
    const entry = { noteId: doc.id, at: Date.now(), hlc: doc.hlc, by: doc.by, title: doc.title, body: doc.body };
    this.backend.add('history', entry).then(() => this._trimHistory(doc.id)).catch(() => {});
  }

  async _trimHistory(noteId) {
    const list = await this.history(noteId);
    for (const e of list.slice(HISTORY_MAX)) await this.backend.del('history', e.key);
  }

  async history(noteId) {
    const list = await this.backend.allWhere('history', 'noteId', noteId);
    return list.sort((a, b) => b.at - a.at);
  }

  // ---------- Apparaten ----------

  devices() {
    return [...this.docs.values()]
      .filter((d) => d.kind === 'device')
      .sort((a, b) => (a.id === deviceDocId(this.device.id) ? -1 : 0) - (b.id === deviceDocId(this.device.id) ? -1 : 0)
        || (a.addedAt || 0) - (b.addedAt || 0));
  }

  activeDevices() {
    return this.devices().filter((d) => !d.revoked);
  }

  deviceById(deviceId) {
    return this.docs.get(deviceDocId(deviceId));
  }

  async _writeOwnDeviceDoc() {
    const { id, name, platform } = this.device;
    const pub = this.keys.pub;
    return this._localWrite({
      id: deviceDocId(id), kind: 'device', deviceId: id, name, platform, pub,
      addedBy: id, addedAt: Date.now(), endorsement: await sign(this.keys.privateKey, endorseText(id, pub)),
      revoked: false, vv: {},
    });
  }

  /** Nieuw apparaat toevoegen aan de kluis (na een geslaagde koppeling). */
  async endorseDevice({ deviceId, name, platform, pub }) {
    const existing = this.deviceById(deviceId);
    if (existing && pubFingerprint(existing.pub) === pubFingerprint(pub) && !existing.revoked) return existing;
    return this._localWrite({
      ...(existing || {}),
      id: deviceDocId(deviceId), kind: 'device', deviceId, name, platform, pub,
      addedBy: this.device.id, addedAt: Date.now(),
      endorsement: await sign(this.keys.privateKey, endorseText(deviceId, pub)),
      revoked: false, vv: existing?.vv || {},
    });
  }

  /**
   * Mag dit apparaat met ons synchroniseren?
   * Ja als we het kennen (en het niet is ingetrokken), of als een apparaat dat
   * we kennen het heeft goedgekeurd (handtekening).
   */
  async trustDevice(rec) {
    if (!rec || rec.kind !== 'device' || !rec.pub || !rec.deviceId) return { ok: false, reason: 'onbekend' };
    const known = this.deviceById(rec.deviceId);
    if (known) {
      if (known.revoked) return { ok: false, reason: 'ingetrokken' };
      if (pubFingerprint(known.pub) !== pubFingerprint(rec.pub)) return { ok: false, reason: 'sleutel klopt niet' };
      return { ok: true, record: known };
    }
    const endorser = this.deviceById(rec.addedBy);
    if (!endorser || endorser.revoked) return { ok: false, reason: 'onbekend' };
    const good = await verify(endorser.pub, endorseText(rec.deviceId, rec.pub), rec.endorsement);
    if (!good) return { ok: false, reason: 'handtekening ongeldig' };
    const stored = await this.applyRemote(rec, 'trust');
    return { ok: true, record: stored };
  }

  async renameDevice(deviceId, name) {
    const doc = this.deviceById(deviceId);
    if (!doc) return null;
    if (deviceId === this.device.id) {
      this.device = { ...this.device, name };
      await this.backend.put('meta', this.device, 'device');
    }
    return this._localWrite({ ...doc, name });
  }

  async revokeDevice(deviceId) {
    const doc = this.deviceById(deviceId);
    if (!doc || deviceId === this.device.id) return null;
    delete this.peers[deviceId];
    this._savePeers();
    return this._localWrite({ ...doc, revoked: true, revokedAt: Date.now() });
  }

  // ---------- Kluis koppelen ----------

  vaultSize() {
    return { devices: this.activeDevices().length, notes: this.notes().length };
  }

  async adoptVault({ key, name }) {
    const vault = { key, name: name || 'Mijn notities', createdAt: Date.now() };
    await this.backend.put('meta', vault, 'vault');
    await this._setVault(vault);
    // Apparaten van de oude groep horen niet bij de nieuwe kluis.
    for (const d of this.devices()) {
      this.docs.delete(d.id);
      await this.backend.del('docs', d.id);
    }
    this.peers = {};
    this._savePeers();
    this._emit('vault', { vaultId: this.vaultId });
  }

  async renameVault(name) {
    this.vault = { ...this.vault, name };
    await this.backend.put('meta', this.vault, 'vault');
    this._emit('vault', { vaultId: this.vaultId });
  }

  // ---------- Wat hebben de andere apparaten? ----------

  peer(deviceId) {
    if (!this.peers[deviceId]) this.peers[deviceId] = { known: {}, lastSync: 0, lastSeen: 0 };
    return this.peers[deviceId];
  }

  notePeerHas(deviceId, docId, rev) {
    this.peer(deviceId).known[docId] = rev;
    this._savePeers();
  }

  setPeerSummary(deviceId, summary) {
    const p = this.peer(deviceId);
    p.known = { ...summary };
    p.lastSeen = Date.now();
    this._savePeers();
  }

  markSynced(deviceId) {
    const p = this.peer(deviceId);
    p.lastSync = Date.now();
    p.lastSeen = Date.now();
    this._savePeers();
    this._emit('peers', {});
  }

  _savePeers() {
    clearTimeout(this._peerSaveTimer);
    this._peerSaveTimer = setTimeout(() => {
      this.backend.put('meta', this.peers, 'peers');
      this._emit('peers', {});
    }, 150);
  }

  async flush() {
    clearTimeout(this._peerSaveTimer);
    await this.backend.put('meta', this.peers, 'peers');
  }

  /** Op hoeveel apparaten staat deze versie van de notitie (dit apparaat meegeteld)? */
  copiesOf(doc) {
    let n = 1;
    for (const dev of this.activeDevices()) {
      if (dev.deviceId === this.device.id) continue;
      if (this.peers[dev.deviceId]?.known?.[doc.id] === doc.rev) n++;
    }
    return n;
  }

  /** Overzicht van hoe veilig de notities zijn. */
  safety() {
    const notes = [...this.docs.values()].filter((d) => d.kind === 'note' && !d.purged);
    const res = { total: notes.length, onlyHere: [], two: 0, threePlus: 0, devices: this.activeDevices().length };
    for (const n of notes) {
      const c = this.copiesOf(n);
      if (c <= 1) res.onlyHere.push(n);
      else if (c === 2) res.two++;
      else res.threePlus++;
    }
    return res;
  }

  /** Hoeveel notities heeft een ander apparaat in de actuele versie? */
  peerCoverage(deviceId) {
    const notes = [...this.docs.values()].filter((d) => d.kind === 'note' && !d.purged);
    const known = this.peers[deviceId]?.known || {};
    return { have: notes.filter((n) => known[n.id] === n.rev).length, total: notes.length };
  }

  // ---------- Back-up en export ----------

  backupPayload() {
    return {
      exportedAt: new Date().toISOString(),
      vaultName: this.vault.name,
      docs: [...this.docs.values()].filter((d) => d.kind === 'note' && !d.purged),
    };
  }

  async importPayload(payload) {
    let changed = 0;
    for (const d of payload?.docs || []) {
      if (d.kind !== 'note') continue;
      const before = this.docs.get(d.id)?.rev;
      const after = await this.applyRemote(d, 'import');
      if (after && after.rev !== before) changed++;
    }
    await this._saveClock();
    return changed;
  }

  toMarkdown() {
    return this.notes()
      .map((n) => `# ${noteTitle(n)}\n\n${n.body || ''}\n`)
      .join('\n---\n\n');
  }

  async wipe() {
    await this.backend.clearAll();
  }
}
