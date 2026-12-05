// Cryptografie op basis van WebCrypto (werkt in browsers, Android WebView en Node).

const subtle = globalThis.crypto.subtle;
const te = new TextEncoder();
const td = new TextDecoder();

export const utf8 = (s) => te.encode(s);
export const fromUtf8 = (b) => td.decode(b);

export function randomBytes(n) {
  return globalThis.crypto.getRandomValues(new Uint8Array(n));
}

export function randomId(bytes = 8) {
  return [...randomBytes(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function toHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function concatBytes(...parts) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function b64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(str) {
  const s = str.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '==='.slice((s.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256(bytes) {
  return new Uint8Array(await subtle.digest('SHA-256', bytes));
}

// ---------- Symmetrische versleuteling (AES-256-GCM) ----------

export async function importAesKey(raw) {
  return subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** Leidt een sleutel af uit materiaal + doel (zodat één geheim niet voor twee dingen wordt gebruikt). */
export async function deriveKey(material, purpose) {
  const raw = await sha256(concatBytes(utf8(`notitiekluis/${purpose}/v1`), material));
  return importAesKey(raw);
}

export async function encrypt(key, plain) {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
  return concatBytes(iv, ct);
}

export async function decrypt(key, data) {
  const iv = data.subarray(0, 12);
  const ct = data.subarray(12);
  return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv }, key, ct));
}

export async function encryptJson(key, obj) {
  return encrypt(key, utf8(JSON.stringify(obj)));
}

export async function decryptJson(key, data) {
  return JSON.parse(fromUtf8(await decrypt(key, data)));
}

// ---------- Apparaatsleutels (ECDSA P-256) ----------

export async function generateDeviceKeys() {
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const jwk = await subtle.exportKey('jwk', pair.publicKey);
  return { privateKey: pair.privateKey, pub: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } };
}

export async function sign(privateKey, text) {
  const sig = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, utf8(text));
  return b64url(new Uint8Array(sig));
}

export async function verify(pub, text, sig) {
  try {
    const key = await subtle.importKey('jwk', { ...pub, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromB64url(sig), utf8(text));
  } catch {
    return false;
  }
}

export function pubFingerprint(pub) {
  return `${pub.crv}:${pub.x}:${pub.y}`;
}

// ---------- Wachtwoord-back-ups ----------

export const BACKUP_ITERATIONS = 600000;

export async function passwordKey(password, salt, iterations = BACKUP_ITERATIONS) {
  const base = await subtle.importKey('raw', utf8(password.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptBackup(password, payload, iterations = BACKUP_ITERATIONS) {
  const salt = randomBytes(16);
  const key = await passwordKey(password, salt, iterations);
  const data = await encryptJson(key, payload);
  return {
    format: 'notitiekluis-backup',
    version: 1,
    kdf: { name: 'PBKDF2-SHA256', iterations, salt: b64url(salt) },
    data: b64url(data),
  };
}

export async function decryptBackup(password, file) {
  if (!file || file.format !== 'notitiekluis-backup') throw new Error('Dit is geen Notitiekluis-back-up.');
  const key = await passwordKey(password, fromB64url(file.kdf.salt), file.kdf.iterations);
  try {
    return await decryptJson(key, fromB64url(file.data));
  } catch {
    throw new Error('Wachtwoord klopt niet (of het bestand is beschadigd).');
  }
}

// ---------- Controle-emoji (Short Authentication String) ----------

export const SAS_WORDS = [
  ['🐶', 'hond'], ['🐱', 'kat'], ['🦁', 'leeuw'], ['🐴', 'paard'], ['🦄', 'eenhoorn'], ['🐷', 'varken'],
  ['🐘', 'olifant'], ['🐰', 'konijn'], ['🐼', 'panda'], ['🐓', 'haan'], ['🐧', 'pinguïn'], ['🐢', 'schildpad'],
  ['🐟', 'vis'], ['🐙', 'octopus'], ['🦋', 'vlinder'], ['🌷', 'tulp'], ['🌳', 'boom'], ['🌵', 'cactus'],
  ['🍄', 'paddenstoel'], ['🌏', 'wereldbol'], ['🌙', 'maan'], ['☁️', 'wolk'], ['🔥', 'vuur'], ['🍌', 'banaan'],
  ['🍎', 'appel'], ['🍓', 'aardbei'], ['🌽', 'maïs'], ['🍕', 'pizza'], ['🎂', 'taart'], ['❤️', 'hart'],
  ['😀', 'lach'], ['🤖', 'robot'], ['🎩', 'hoed'], ['👓', 'bril'], ['🔧', 'moersleutel'], ['🎅', 'kerstman'],
  ['👍', 'duim'], ['☂️', 'paraplu'], ['⌛', 'zandloper'], ['⏰', 'wekker'], ['🎁', 'cadeau'], ['💡', 'lamp'],
  ['📕', 'boek'], ['✏️', 'potlood'], ['📎', 'paperclip'], ['✂️', 'schaar'], ['🔒', 'slot'], ['🔑', 'sleutel'],
  ['🔨', 'hamer'], ['☎️', 'telefoon'], ['🏁', 'vlag'], ['🚂', 'trein'], ['🚲', 'fiets'], ['✈️', 'vliegtuig'],
  ['🚀', 'raket'], ['🏆', 'beker'], ['⚽', 'voetbal'], ['🎸', 'gitaar'], ['🎺', 'trompet'], ['🔔', 'bel'],
  ['⚓', 'anker'], ['🎧', 'koptelefoon'], ['📁', 'map'], ['📌', 'punaise'],
];

/** 4 controle-emoji (24 bits) uit willekeurige bytes. */
export function sasFromBytes(bytes) {
  const n = (bytes[0] << 16) | (bytes[1] << 8) | bytes[2];
  const out = [];
  for (let i = 3; i >= 0; i--) {
    const [emoji, word] = SAS_WORDS[(n >> (i * 6)) & 63];
    out.push({ emoji, word });
  }
  return out;
}
