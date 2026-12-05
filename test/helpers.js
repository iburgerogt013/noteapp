import { Repo } from '../app/js/core/repo.js';
import { MemoryBackend } from '../app/js/core/backends.js';
import { Session } from '../app/js/core/sync.js';
import { deriveKey, randomBytes } from '../app/js/core/crypto.js';

export async function newRepo(name) {
  return Repo.open(new MemoryBackend(), { deviceName: name, platform: 'test' });
}

/** Twee pipes die met elkaar verbonden zijn (zoals een DataChannel). */
export function pipePair() {
  const a = { open: true };
  const b = { open: true };
  const deliver = (to, data) => setTimeout(() => to.open && to.onmessage?.(data), 0);
  a.send = async (d) => a.open && deliver(b, d);
  b.send = async (d) => b.open && deliver(a, d);
  const close = () => {
    if (!a.open) return;
    a.open = b.open = false;
    setTimeout(() => { a.onclose?.(); b.onclose?.(); }, 0);
  };
  a.close = close;
  b.close = close;
  return [a, b];
}

export function waitFor(target, type, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), timeout);
    target.addEventListener(type, (e) => { clearTimeout(t); resolve(e.detail); }, { once: true });
  });
}

export const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

/** Koppel repo b aan repo a (via controle-emoji) en wacht tot alles gesynchroniseerd is. */
export async function pair(a, b, { confirmA = true, confirmB = true } = {}) {
  const [pa, pb] = pipePair();
  const secret = randomBytes(16);
  const key = await deriveKey(secret, 'pair');
  const material = randomBytes(8);
  const sa = new Session({ repo: a, pipe: pa, key, allowPair: true, sasMaterial: material });
  const sb = new Session({ repo: b, pipe: pb, key, allowPair: true, sasMaterial: material });
  sa.addEventListener('sas', () => sa.confirmSas(confirmA));
  sb.addEventListener('sas', () => sb.confirmSas(confirmB));
  const done = Promise.all([waitFor(sa, 'synced'), waitFor(sb, 'synced')]);
  await sa.start();
  await sb.start();
  await done;
  await tick(100);
  return { sa, sb };
}

/** Verbind twee repo's van dezelfde kluis. */
export async function connect(a, b, { expectSync = true } = {}) {
  const [pa, pb] = pipePair();
  const sa = new Session({ repo: a, pipe: pa, key: a.vaultKey });
  const sb = new Session({ repo: b, pipe: pb, key: b.vaultKey });
  const done = expectSync
    ? Promise.all([waitFor(sa, 'synced'), waitFor(sb, 'synced')])
    : Promise.race([waitFor(sa, 'closed'), waitFor(sb, 'closed')]);
  await sa.start();
  await sb.start();
  const r = await done;
  await tick(100);
  return { sa, sb, result: r };
}

export function noteSet(repo) {
  return repo.notes().map((n) => `${n.id}:${n.title}:${n.body}`).sort();
}
