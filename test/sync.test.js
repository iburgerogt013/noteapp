import test from 'node:test';
import assert from 'node:assert/strict';
import { newRepo, pair, connect, noteSet, tick, pipePair, waitFor } from './helpers.js';
import { Session } from '../app/js/core/sync.js';
import { deriveKey, randomBytes } from '../app/js/core/crypto.js';

test('koppelen: nieuw apparaat krijgt alle notities en de kluis', async () => {
  const laptop = await newRepo('Laptop');
  const phone = await newRepo('Telefoon');
  await laptop.createNote({ title: 'Boodschappen', body: 'melk' });
  await laptop.createNote({ title: 'Ideeën', body: 'app bouwen' });
  await laptop.createNote({ title: 'Derde', body: '' });
  await phone.createNote({ title: 'Van de telefoon', body: 'al aanwezig' });

  await pair(laptop, phone);

  assert.equal(phone.vaultId, laptop.vaultId, 'telefoon hoort nu bij dezelfde kluis');
  assert.deepEqual(noteSet(phone), noteSet(laptop));
  assert.equal(laptop.notes().length, 4, 'notities van de telefoon zijn niet verloren gegaan');
  assert.equal(laptop.activeDevices().length, 2);
  assert.equal(phone.activeDevices().length, 2);
  for (const n of laptop.notes()) assert.equal(laptop.copiesOf(n), 2);
  assert.equal(laptop.safety().onlyHere.length, 0);
});

test('koppelen: grootste groep is de gastheer, ongeacht wie de code toont', async () => {
  const a = await newRepo('A');
  const b = await newRepo('B');
  await pair(a, b);
  const fresh = await newRepo('Nieuw');
  const vid = a.vaultId;
  await pair(fresh, a); // nieuw apparaat "toont de code"
  assert.equal(fresh.vaultId, vid);
  assert.equal(a.vaultId, vid);
});

test('koppelen: zonder bevestiging van de controle-emoji geen sleuteloverdracht', async () => {
  const a = await newRepo('A');
  const b = await newRepo('B');
  await a.createNote({ title: 'geheim' });
  const [pa, pb] = pipePair();
  const key = await deriveKey(randomBytes(16), 'pair');
  const sa = new Session({ repo: a, pipe: pa, key, allowPair: true });
  const sb = new Session({ repo: b, pipe: pb, key, allowPair: true });
  sa.addEventListener('sas', () => sa.confirmSas(true));
  sb.addEventListener('sas', () => sb.confirmSas(false));
  const closed = waitFor(sa, 'closed');
  await sa.start();
  await sb.start();
  await closed;
  assert.notEqual(b.vaultId, a.vaultId);
  assert.equal(b.notes().length, 0);
});

test('live: wijzigingen gaan direct over, ook via een derde apparaat', async () => {
  const a = await newRepo('A');
  const b = await newRepo('B');
  const c = await newRepo('C');
  await pair(a, b);
  await pair(a, c);
  // b en c kennen elkaar via a (handtekening van a)
  const n = await b.createNote({ title: 'via B', body: 'hoi' });
  await tick(300);
  assert.equal(a.get(n.id)?.body, 'hoi');
  assert.equal(c.get(n.id)?.body, 'hoi', 'doorgestuurd via A');
  await c.updateNote(n.id, { body: 'hoi terug' });
  await tick(300);
  assert.equal(b.get(n.id).body, 'hoi terug');
});

test('een apparaat dat via een ander apparaat is toegevoegd, wordt vertrouwd', async () => {
  const a = await newRepo('A');
  const b = await newRepo('B');
  await pair(a, b);
  const c = await newRepo('C');
  await pair(b, c); // C kent A, maar A kent C nog niet
  // verbreek alles en laat C direct met A praten
  const { result } = await connect(c, a);
  assert.ok(result);
  assert.ok(a.deviceById(c.device.id));
});

test('offline gelijktijdig bewerken -> beide versies bewaard', async () => {
  const a = await newRepo('A');
  const b = await newRepo('B');
  const { sa, sb } = await pair(a, b);
  const n = await a.createNote({ title: 'Plan', body: 'begin' });
  await tick(200);
  sa.close('test');
  await tick(50);
  assert.equal(sb.state, 'closed');
  await a.updateNote(n.id, { body: 'versie van A' });
  await tick(5);
  await b.updateNote(n.id, { body: 'versie van B' });
  await connect(a, b);
  const da = a.get(n.id);
  const db = b.get(n.id);
  assert.equal(da.rev, db.rev);
  assert.equal(da.body, 'versie van B');
  const copiesA = a.conflictsOf(da);
  const copiesB = b.conflictsOf(db);
  assert.equal(copiesA.length, 1);
  assert.equal(copiesA[0].body, 'versie van A');
  assert.equal(copiesB[0].rev, copiesA[0].rev, 'beide apparaten hebben dezelfde kopie');
  // Conflict oplossen door beide te bewaren
  await a.resolveConflict(copiesA[0].id, 'both');
  await tick(300);
  assert.match(b.get(n.id).body, /versie van B[\s\S]*versie van A/);
  assert.equal(b.conflictsOf(b.get(n.id)).length, 0);
});

test('verloren apparaat intrekken: het mag niet meer synchroniseren', async () => {
  const a = await newRepo('A');
  const b = await newRepo('B');
  const lost = await newRepo('Kwijt');
  await pair(a, b);
  const { sa } = await pair(a, lost);
  sa.close('weg');
  await tick(50);
  await a.revokeDevice(lost.device.id);
  await connect(a, b); // b hoort van de intrekking
  assert.equal(b.deviceById(lost.device.id).revoked, true);
  await a.createNote({ title: 'na verlies' });
  const r1 = await connect(lost, b, { expectSync: false });
  assert.ok(r1.result.reason);
  assert.equal(lost.notes().some((x) => x.title === 'na verlies'), false);
});

test('veiligheidsmeter: telt op hoeveel apparaten een notitie staat', async () => {
  const a = await newRepo('A');
  const b = await newRepo('B');
  await a.createNote({ title: 'eerst' });
  assert.equal(a.safety().onlyHere.length, 1);
  const { sa } = await pair(a, b);
  assert.equal(a.safety().onlyHere.length, 0);
  sa.close();
  await tick(50);
  const n = await a.createNote({ title: 'later' });
  assert.equal(a.copiesOf(n), 1);
  assert.equal(a.safety().onlyHere.length, 1);
  await connect(a, b);
  assert.equal(a.copiesOf(a.get(n.id)), 2);
});

test('back-up met wachtwoord terugzetten op een nieuw apparaat', async () => {
  const { encryptBackup, decryptBackup } = await import('../app/js/core/crypto.js');
  const a = await newRepo('A');
  await a.createNote({ title: 'bewaar mij', body: 'belangrijk' });
  const file = await encryptBackup('wachtwoord123', a.backupPayload(), 1000);
  const fresh = await newRepo('Nieuw');
  const n = await fresh.importPayload(await decryptBackup('wachtwoord123', file));
  assert.equal(n, 1);
  assert.equal(fresh.notes()[0].body, 'belangrijk');
});

test('koppelen: groet die binnenkomt vóórdat de andere kant klaar is, gaat niet verloren', async () => {
  // Nagebootst: de telefoon is sneller en stuurt zijn groet terwijl de website
  // nog bezig is (sleutel berekenen, scherm klaarzetten). Vroeger ging die groet
  // verloren: de telefoon toonde de plaatjes, de website bleef op "Verbinden…".
  const a = await newRepo('Website');
  const b = await newRepo('Telefoon');
  const [pa, pb] = pipePair();
  const key = await deriveKey(randomBytes(16), 'pair');
  const material = randomBytes(8);
  const sa = new Session({ repo: a, pipe: pa, key, allowPair: true, sasMaterial: material });
  const sb = new Session({ repo: b, pipe: pb, key, allowPair: true, sasMaterial: material });
  sb.addEventListener('sas', () => sb.confirmSas(true));
  await sb.start();
  await tick(80); // groet van B is al bij A aangekomen
  const sasSeen = waitFor(sa, 'sas', 2000);
  sa.addEventListener('sas', () => sa.confirmSas(true));
  const done = Promise.all([waitFor(sa, 'synced'), waitFor(sb, 'synced')]);
  await sa.start();
  await sasSeen;
  await done;
  assert.equal(a.vaultId, b.vaultId);
});
