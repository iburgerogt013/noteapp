// Rechtstreekse WebRTC-verbinding tussen twee apparaten (DataChannel).
// De gegevens gaan van apparaat naar apparaat; er staat geen server tussen.
// (Extra laag: alle berichten worden daarbinnen ook nog eens met AES-GCM versleuteld.)

import { parseSdp, buildSdp } from './codec.js';

const CHUNK = 16 * 1024 - 1;
const HIGH_WATER = 1024 * 1024;

function gathered(pc, ms) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const t = setTimeout(resolve, ms);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(t);
        resolve();
      }
    });
  });
}

export class Link {
  constructor({ iceServers = [], gatherMs = 2500 } = {}) {
    this.pc = new RTCPeerConnection({ iceServers });
    this.gatherMs = gatherMs;
    this.dc = null;
    this.isOpen = false;
    this.closed = false;
    this.onmessage = null;
    this.onclose = null;
    this._parts = [];
    this._openWaiters = [];
    this.pc.addEventListener('connectionstatechange', () => {
      if (['failed', 'closed'].includes(this.pc.connectionState)) this._close();
    });
  }

  _wire(dc) {
    this.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = HIGH_WATER / 4;
    dc.onopen = () => {
      this.isOpen = true;
      this._openWaiters.forEach((w) => w.resolve());
      this._openWaiters = [];
    };
    dc.onclose = () => this._close();
    dc.onmessage = (e) => this._onChunk(new Uint8Array(e.data));
  }

  _onChunk(buf) {
    this._parts.push(buf.subarray(1));
    if (buf[0] === 0) {
      const len = this._parts.reduce((n, p) => n + p.length, 0);
      const out = new Uint8Array(len);
      let o = 0;
      for (const p of this._parts) {
        out.set(p, o);
        o += p.length;
      }
      this._parts = [];
      this.onmessage?.(out);
    }
  }

  /** Maak een aanbod. Geeft de velden voor een verbindingscode terug. */
  async offer() {
    this._wire(this.pc.createDataChannel('notitiekluis', { ordered: true }));
    await this.pc.setLocalDescription(await this.pc.createOffer());
    await gathered(this.pc, this.gatherMs);
    return parseSdp(this.pc.localDescription.sdp);
  }

  /** Beantwoord een aanbod. */
  async answer(offer) {
    this.pc.addEventListener('datachannel', (e) => this._wire(e.channel));
    this.remoteFp = offer.fp;
    await this.pc.setRemoteDescription({ type: 'offer', sdp: buildSdp({ ...offer, setup: 'actpass' }) });
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    await gathered(this.pc, this.gatherMs);
    return parseSdp(this.pc.localDescription.sdp);
  }

  /** Verwerk het antwoord op ons aanbod. */
  async accept(answer) {
    this.remoteFp = answer.fp;
    const setup = answer.setup === 'passive' ? 'passive' : 'active';
    await this.pc.setRemoteDescription({ type: 'answer', sdp: buildSdp({ ...answer, setup }) });
  }

  get localFp() {
    return parseSdp(this.pc.localDescription?.sdp || '').fp;
  }

  waitOpen(ms = 20000) {
    if (this.isOpen) return Promise.resolve();
    if (this.closed) return Promise.reject(new Error('Verbinding gesloten'));
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Geen verbinding gelukt. Zijn beide apparaten online, bij voorkeur op hetzelfde wifi-netwerk?')), ms);
      this._openWaiters.push({
        resolve: () => { clearTimeout(t); resolve(); },
        reject: (e) => { clearTimeout(t); reject(e); },
      });
    });
  }

  async send(bytes) {
    if (!this.dc || this.dc.readyState !== 'open') throw new Error('Verbinding is niet open');
    // Elk stuk begint met 1 byte: 1 = er komt nog meer, 0 = laatste stuk.
    for (let i = 0; i < bytes.length; i += CHUNK) {
      if (this.dc.bufferedAmount > HIGH_WATER) {
        await new Promise((r) => this.dc.addEventListener('bufferedamountlow', r, { once: true }));
      }
      const part = bytes.subarray(i, i + CHUNK);
      const frame = new Uint8Array(part.length + 1);
      frame[0] = i + CHUNK >= bytes.length ? 0 : 1;
      frame.set(part, 1);
      this.dc.send(frame);
    }
  }

  close() {
    try { this.dc?.close(); } catch { /* */ }
    try { this.pc.close(); } catch { /* */ }
    this._close();
  }

  _close() {
    if (this.closed) return;
    this.closed = true;
    this.isOpen = false;
    this._openWaiters.forEach((w) => w.reject(new Error('Verbinding gesloten')));
    this._openWaiters = [];
    this.onclose?.();
  }
}
