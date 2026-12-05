// Optioneel "doorgeefluik" (relay) om apparaten elkaar automatisch te laten vinden.
//
// Het doorgeefluik geeft alleen korte, versleutelde verbindingsberichten door
// (wie ben je, hoe kan ik je bereiken). Je notities gaan er NOOIT doorheen: die
// gaan daarna rechtstreeks tussen de apparaten. Het doorgeefluik kan de berichten
// ook niet lezen: ze zijn versleuteld met de sleutel van jouw kluis.

import { encryptJson, decryptJson, b64url, fromB64url } from '../core/crypto.js';

export class RelayClient extends EventTarget {
  constructor({ url, room, me, key }) {
    super();
    this.url = url.replace(/\/+$/, '');
    this.room = room;
    this.me = me;
    this.key = key;
    this.es = null;
    this.connected = false;
  }

  start() {
    this.stop();
    const es = new EventSource(`${this.url}/v1/rooms/${this.room}/events?peer=${encodeURIComponent(this.me)}`);
    this.es = es;
    es.onopen = () => {
      this.connected = true;
      this.dispatchEvent(new CustomEvent('status', { detail: { connected: true } }));
      this.send(null, { t: 'here' });
    };
    es.onerror = () => {
      this.connected = false;
      this.dispatchEvent(new CustomEvent('status', { detail: { connected: false } }));
    };
    es.onmessage = async (e) => {
      try {
        const { from, data } = JSON.parse(e.data);
        if (!from || from === this.me) return;
        const msg = await decryptJson(this.key, fromB64url(data));
        this.dispatchEvent(new CustomEvent('signal', { detail: { from, msg } }));
      } catch {
        // Niet voor ons (andere sleutel) of beschadigd: negeren.
      }
    };
  }

  async send(to, msg) {
    const data = b64url(await encryptJson(this.key, msg));
    const res = await fetch(`${this.url}/v1/rooms/${this.room}/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: this.me, to, data }),
    });
    if (!res.ok) throw new Error(`Doorgeefluik antwoordt niet (${res.status})`);
  }

  stop() {
    this.es?.close();
    this.es = null;
    this.connected = false;
  }
}

/** Snel controleren of een doorgeefluik bereikbaar is. */
export async function pingRelay(url) {
  const res = await fetch(`${url.replace(/\/+$/, '')}/v1/health`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Status ${res.status}`);
  return res.json();
}
