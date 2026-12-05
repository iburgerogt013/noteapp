// Verbindingscodes: een WebRTC-aanbod of -antwoord, zo klein mogelijk gemaakt
// zodat het in een makkelijk scanbare QR-code past (± 150 tekens).
//
// We bewaren alleen wat echt nodig is (ICE-gebruikersnaam/wachtwoord,
// DTLS-vingerafdruk, kandidaat-adressen) en bouwen de rest van de SDP zelf op.

import { b64url, fromB64url, utf8, fromUtf8 } from '../core/crypto.js';

export const CODE_PREFIX = 'NK1';
const TYPES = ['host', 'srflx', 'prflx', 'relay'];
const SETUPS = ['actpass', 'active', 'passive'];
const PRIORITY = { host: 2122260223, srflx: 1686052607, prflx: 1845501695, relay: 41885439 };

export function parseSdp(sdp) {
  const get = (re) => (sdp.match(re) || [])[1];
  const fp = sdp.match(/a=fingerprint:(\S+) ([0-9A-Fa-f:]+)/);
  const cands = [];
  const seen = new Set();
  for (const m of sdp.matchAll(/a=candidate:\S+ (\d) (\S+) \d+ (\S+) (\d+) typ (\S+)/g)) {
    const [, component, proto, addr, port, typ] = m;
    if (component !== '1' || proto.toLowerCase() !== 'udp' || !TYPES.includes(typ)) continue;
    const key = `${addr}:${port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cands.push({ typ, addr, port: Number(port) });
  }
  return {
    ufrag: get(/a=ice-ufrag:(\S+)/),
    pwd: get(/a=ice-pwd:(\S+)/),
    setup: get(/a=setup:(\S+)/) || 'actpass',
    fp: fp ? { alg: fp[1].toLowerCase(), bytes: Uint8Array.from(fp[2].split(':').map((h) => parseInt(h, 16))) } : null,
    cands: cands.slice(0, 10),
  };
}

export function buildSdp(f) {
  const lines = [
    'v=0',
    `o=- ${Math.floor(Math.random() * 1e15)} 2 IN IP4 127.0.0.1`,
    's=-',
    't=0 0',
    'a=group:BUNDLE 0',
    'a=msid-semantic: WMS',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
  ];
  f.cands.forEach((c, i) => {
    const extra = c.typ === 'host' ? '' : ' raddr 0.0.0.0 rport 0';
    lines.push(`a=candidate:${i + 1} 1 udp ${PRIORITY[c.typ] - i} ${c.addr} ${c.port} typ ${c.typ}${extra} generation 0`);
  });
  lines.push(
    `a=ice-ufrag:${f.ufrag}`,
    `a=ice-pwd:${f.pwd}`,
    'a=ice-options:trickle',
    `a=fingerprint:${f.fp.alg} ${[...f.fp.bytes].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':')}`,
    `a=setup:${f.setup}`,
    'a=mid:0',
    'a=sctp-port:5000',
    'a=max-message-size:262144',
  );
  if (f.cands.length) lines.push('a=end-of-candidates');
  return `${lines.join('\r\n')}\r\n`;
}

// ---------- binaire codering ----------

class Writer {
  constructor() { this.parts = []; }
  byte(b) { this.parts.push(b & 255); }
  bytes(arr) { for (const b of arr) this.parts.push(b); }
  str(s) { const b = utf8(s); this.byte(b.length); this.bytes(b); }
  done() { return Uint8Array.from(this.parts); }
}

class Reader {
  constructor(buf) { this.buf = buf; this.i = 0; }
  byte() {
    if (this.i >= this.buf.length) throw new Error('Deze code is onvolledig. Kopieer of scan hem opnieuw.');
    return this.buf[this.i++];
  }
  bytes(n) {
    if (this.i + n > this.buf.length) throw new Error('Deze code is onvolledig. Kopieer of scan hem opnieuw.');
    const out = this.buf.subarray(this.i, this.i + n);
    this.i += n;
    return out;
  }
  str() { return fromUtf8(this.bytes(this.byte())); }
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const MDNS = /^([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})\.local$/i;

function writeAddr(w, typ, addr) {
  const t = TYPES.indexOf(typ) << 4;
  let m = addr.match(IPV4);
  if (m) {
    w.byte(t | 0);
    w.bytes(m.slice(1).map(Number));
    return;
  }
  m = addr.match(MDNS);
  if (m) {
    w.byte(t | 1);
    const hex = m.slice(1).join('');
    for (let i = 0; i < 32; i += 2) w.byte(parseInt(hex.slice(i, i + 2), 16));
    return;
  }
  w.byte(t | 2);
  w.str(addr);
}

function readAddr(r) {
  const b = r.byte();
  const typ = TYPES[b >> 4] || 'host';
  const kind = b & 15;
  let addr;
  if (kind === 0) addr = [...r.bytes(4)].join('.');
  else if (kind === 1) {
    const h = [...r.bytes(16)].map((x) => x.toString(16).padStart(2, '0')).join('');
    addr = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}.local`;
  } else addr = r.str();
  return { typ, addr };
}

/**
 * @param {{kind:'offer'|'answer', secret?:Uint8Array, ufrag, pwd, setup, fp, cands}} c
 */
export function encodeCode(c) {
  const w = new Writer();
  w.byte(1); // versie
  w.byte((c.kind === 'answer' ? 1 : 0) | (c.secret ? 2 : 0) | (SETUPS.indexOf(c.setup) << 4));
  if (c.secret) w.bytes(c.secret);
  w.str(c.ufrag);
  w.str(c.pwd);
  if (c.fp.alg === 'sha-256' && c.fp.bytes.length === 32) {
    w.byte(0);
  } else {
    w.byte(255);
    w.str(c.fp.alg);
    w.byte(c.fp.bytes.length);
  }
  w.bytes(c.fp.bytes);
  w.byte(c.cands.length);
  for (const cand of c.cands) {
    writeAddr(w, cand.typ, cand.addr);
    w.byte(cand.port >> 8);
    w.byte(cand.port);
  }
  return CODE_PREFIX + b64url(w.done());
}

/** Haalt de code uit een tekst of link (bijv. https://…/#k=NK1…). */
export function extractCode(text) {
  const m = String(text || '').match(/NK1[A-Za-z0-9_-]{20,}/);
  return m ? m[0] : null;
}

export function decodeCode(text) {
  const code = extractCode(text);
  if (!code) throw new Error('Dit is geen geldige Notitiekluis-code.');
  let bytes;
  try {
    bytes = fromB64url(code.slice(CODE_PREFIX.length));
  } catch {
    throw new Error('Deze code is onvolledig of beschadigd. Kopieer of scan hem opnieuw.');
  }
  const r = new Reader(bytes);
  if (r.byte() !== 1) throw new Error('Deze code is van een andere versie van de app.');
  const flags = r.byte();
  const out = {
    kind: flags & 1 ? 'answer' : 'offer',
    setup: SETUPS[(flags >> 4) & 3] || 'actpass',
  };
  if (flags & 2) out.secret = Uint8Array.from(r.bytes(16));
  out.ufrag = r.str();
  out.pwd = r.str();
  const algByte = r.byte();
  if (algByte === 0) out.fp = { alg: 'sha-256', bytes: Uint8Array.from(r.bytes(32)) };
  else {
    const alg = r.str();
    out.fp = { alg, bytes: Uint8Array.from(r.bytes(r.byte())) };
  }
  const n = r.byte();
  out.cands = [];
  for (let i = 0; i < n; i++) {
    const { typ, addr } = readAddr(r);
    const port = (r.byte() << 8) | r.byte();
    out.cands.push({ typ, addr, port });
  }
  return out;
}
