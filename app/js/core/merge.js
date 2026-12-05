// Samenvoegen van documenten (notities en apparaten) tussen apparaten.
//
// Elk document heeft:
//   hlc  – tijdstempel van de laatste wijziging (Hybrid Logical Clock)
//   vv   – versievector {apparaatId: teller}: welke wijzigingen dit document "gezien" heeft
//   rev  – korte vingerafdruk van de toestand (om snel te vergelijken)
//
// Regels:
//   * Heeft de ene versie alle wijzigingen van de andere gezien, dan wint die.
//   * Zijn ze los van elkaar gewijzigd, dan wint de nieuwste (hoogste hlc).
//     De verliezende tekst gaat NIET verloren: daarvan wordt een aparte
//     "conflictkopie" gemaakt (net als bij Syncthing/Dropbox). Elk apparaat maakt
//     precies dezelfde kopie (zelfde id, zelfde inhoud), dus ook die synchroniseert netjes.
//   * Het samenvoegen is commutatief, associatief en idempotent: de volgorde waarin
//     apparaten elkaar zien maakt voor het eindresultaat niet uit.

export function compareVV(a = {}, b = {}) {
  let aBigger = false;
  let bBigger = false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const x = a[k] || 0;
    const y = b[k] || 0;
    if (x > y) aBigger = true;
    else if (y > x) bBigger = true;
  }
  if (aBigger && bBigger) return 'concurrent';
  if (aBigger) return 'gt';
  if (bBigger) return 'lt';
  return 'eq';
}

export function maxVV(a = {}, b = {}) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = Math.max(out[k] || 0, v);
  return out;
}

export function incVV(vv = {}, node) {
  return { ...vv, [node]: (vv[node] || 0) + 1 };
}

function sortedVV(vv = {}) {
  return Object.keys(vv)
    .sort()
    .map((k) => `${k}:${vv[k]}`)
    .join(',');
}

// FNV-1a 32 bit, tweemaal met verschillende seeds -> 64 bit hex.
function fnv(str, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function computeRev(doc) {
  const s = JSON.stringify([doc.hlc, sortedVV(doc.vv), doc.deleted ? 1 : 0, doc.revoked ? 1 : 0]);
  return fnv(s, 0x811c9dc5) + fnv(s, 0x01000193 ^ 0xdeadbeef);
}

export function withRev(doc) {
  doc.rev = computeRev(doc);
  return doc;
}

/** Een lokale bewerking: nieuwe tijd, eigen teller omhoog. */
export function localEdit(doc, node, hlc, patch = {}) {
  return withRev({ ...doc, ...patch, hlc, by: node, vv: incVV(doc.vv, node) });
}

function newest(a, b) {
  if (a.hlc !== b.hlc) return a.hlc > b.hlc ? a : b;
  return (a.rev || '') >= (b.rev || '') ? a : b;
}

/**
 * Voeg twee versies van hetzelfde document samen.
 * Geeft het resultaat terug (kan een van de twee invoer-objecten zijn).
 */
export function mergeDocs(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (a.rev && a.rev === b.rev) return a;
  const order = compareVV(a.vv, b.vv);
  if (order === 'gt') return a;
  if (order === 'lt') return b;
  const w = newest(a, b);
  const out = { ...w, vv: maxVV(a.vv, b.vv) };
  if (w.kind === 'device') out.revoked = !!(a.revoked || b.revoked);
  return withRev(out);
}

/**
 * Als twee notitieversies los van elkaar zijn bewerkt en de verliezer andere
 * tekst heeft, geef dan een conflictkopie van de verliezer terug (anders null).
 * Deterministisch: elk apparaat maakt exact dezelfde kopie.
 */
export function conflictCopy(a, b) {
  if (!a || !b || a.kind !== 'note' || b.kind !== 'note') return null;
  if (a.rev && a.rev === b.rev) return null;
  if (compareVV(a.vv, b.vv) !== 'concurrent') return null;
  const w = newest(a, b);
  const l = w === a ? b : a;
  if (l.deleted || l.purged) return null;
  if (!w.deleted && (l.title || '') === (w.title || '') && (l.body || '') === (w.body || '')) return null;
  return withRev({
    id: `${l.conflictOf || l.id}~${l.hlc}`,
    kind: 'note',
    title: l.title || '',
    body: l.body || '',
    pinned: false,
    deleted: false,
    createdAt: l.createdAt || 0,
    conflictOf: l.conflictOf || l.id,
    conflictReason: w.deleted ? 'deleted' : 'edited',
    hlc: l.hlc,
    by: l.by,
    vv: {},
  });
}
