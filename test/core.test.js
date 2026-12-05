import test from 'node:test';
import assert from 'node:assert/strict';
import { createClock, parseHlc } from '../app/js/core/hlc.js';
import { mergeDocs, compareVV, withRev, incVV, localEdit, conflictCopy } from '../app/js/core/merge.js';
import {
  encryptBackup, decryptBackup, generateDeviceKeys, sign, verify, deriveKey, encryptJson, decryptJson,
  randomBytes, b64url, fromB64url, sasFromBytes,
} from '../app/js/core/crypto.js';
import { extractTags, noteTitle } from '../app/js/core/repo.js';

test('HLC: monotoon en vergelijkbaar als string', () => {
  let t = 1000;
  const clock = createClock('aaa', undefined, () => t);
  const a = clock.tick();
  const b = clock.tick(); // zelfde wandtijd -> teller omhoog
  t = 999; // klok loopt terug
  const c = clock.tick();
  assert.ok(a < b && b < c);
  clock.observe(createClock('zzz', undefined, () => 5000).tick());
  const d = clock.tick();
  assert.ok(d > c);
  assert.equal(parseHlc(d).node, 'aaa');
});

test('HLC: negeert tijdstempels ver in de toekomst', () => {
  const clock = createClock('a', undefined, () => 1000);
  clock.observe(createClock('b', undefined, () => 1000 + 30 * 24 * 3600 * 1000).tick());
  assert.equal(clock.state().pt, 0);
});

const note = (o) => withRev({ kind: 'note', id: 'n1', title: '', body: '', conflicts: [], ...o });

test('merge: dominante versie wint', () => {
  const a = note({ hlc: '1', vv: { A: 1 }, body: 'oud' });
  const b = note({ hlc: '2', vv: { A: 1, B: 1 }, body: 'nieuw' });
  assert.equal(compareVV(a.vv, b.vv), 'lt');
  assert.equal(mergeDocs(a, b).body, 'nieuw');
  assert.equal(mergeDocs(b, a).body, 'nieuw');
});

test('merge: gelijktijdige bewerking -> nieuwste wint, de andere wordt een conflictkopie', () => {
  const base = { A: 1 };
  const a = note({ hlc: '2.A', vv: incVV(base, 'A'), body: 'versie A', by: 'A' });
  const b = note({ hlc: '3.B', vv: incVV(base, 'B'), body: 'versie B', by: 'B' });
  const ab = mergeDocs(a, b);
  assert.equal(ab.rev, mergeDocs(b, a).rev);
  assert.equal(ab.body, 'versie B');
  const ca = conflictCopy(a, b);
  const cb = conflictCopy(b, a);
  assert.equal(ca.body, 'versie A');
  assert.equal(ca.conflictOf, 'n1');
  assert.deepEqual(ca, cb, 'elk apparaat maakt exact dezelfde kopie');
  assert.equal(conflictCopy(a, ab), null, 'geen kopie als de ene de andere al gezien heeft');
});

test('merge: verwijderen tegelijk met bewerken -> bewerking blijft bewaard als kopie', () => {
  const a = note({ hlc: '9.A', vv: { A: 2 }, deleted: true, body: 'x' });
  const b = note({ hlc: '1.B', vv: { A: 1, B: 1 }, body: 'nog nodig' });
  assert.equal(mergeDocs(a, b).deleted, true);
  const c = conflictCopy(a, b);
  assert.equal(c.body, 'nog nodig');
  assert.equal(c.conflictReason, 'deleted');
});

test('merge: drie apparaten die willekeurig bewerken en uitwisselen komen op hetzelfde uit', () => {
  for (let round = 0; round < 500; round++) {
    const nodes = ['A', 'B', 'C'];
    const local = {};
    let t = 0;
    const start = note({ hlc: '0000.0.A', vv: { A: 1 }, body: 'start', by: 'A' });
    for (const n of nodes) local[n] = start;
    for (let step = 0; step < 12; step++) {
      const n = nodes[Math.floor(Math.random() * 3)];
      if (Math.random() < 0.5) {
        t++;
        local[n] = localEdit(local[n], n, `${String(t).padStart(4, '0')}.0.${n}`, {
          body: `${n}${t}`, deleted: Math.random() < 0.15,
        });
      } else {
        const other = nodes[Math.floor(Math.random() * 3)];
        local[n] = mergeDocs(local[n], local[other]);
      }
    }
    // Iedereen wisselt in willekeurige volgorde uit tot het stabiel is.
    const results = new Set();
    for (let k = 0; k < 6; k++) {
      const copy = { ...local };
      for (let i = 0; i < 12; i++) {
        const x = nodes[Math.floor(Math.random() * 3)];
        const y = nodes[Math.floor(Math.random() * 3)];
        copy[x] = mergeDocs(copy[x], copy[y]);
      }
      for (const x of nodes) for (const y of nodes) copy[x] = mergeDocs(copy[x], copy[y]);
      for (const x of nodes) for (const y of nodes) copy[x] = mergeDocs(copy[x], copy[y]);
      const revs = new Set(nodes.map((x) => copy[x].rev));
      assert.equal(revs.size, 1, `ronde ${round}: apparaten verschillen`);
      results.add(`${copy.A.body}|${!!copy.A.deleted}|${copy.A.rev}`);
    }
    assert.equal(results.size, 1, `ronde ${round}: ${[...results].join(' / ')}`);
  }
});

test('crypto: versleutelen, ondertekenen, back-up', async () => {
  const key = await deriveKey(randomBytes(32), 'test');
  const enc = await encryptJson(key, { a: 'hallo ✓' });
  assert.deepEqual(await decryptJson(key, enc), { a: 'hallo ✓' });
  const other = await deriveKey(randomBytes(32), 'test');
  await assert.rejects(decryptJson(other, enc));

  const k = await generateDeviceKeys();
  const sig = await sign(k.privateKey, 'tekst');
  assert.equal(await verify(k.pub, 'tekst', sig), true);
  assert.equal(await verify(k.pub, 'andere tekst', sig), false);

  const bytes = randomBytes(100);
  assert.deepEqual(fromB64url(b64url(bytes)), bytes);

  const file = await encryptBackup('geheim wachtwoord', { docs: [1, 2, 3] }, 1000);
  assert.deepEqual(await decryptBackup('geheim wachtwoord', file), { docs: [1, 2, 3] });
  await assert.rejects(decryptBackup('fout', file), /Wachtwoord/);

  assert.equal(sasFromBytes(new Uint8Array([1, 2, 3])).length, 4);
});

test('tags en titels', () => {
  assert.deepEqual(extractTags('Boodschappen #thuis en #Werk-lijst, geen#tag').sort(), ['thuis', 'werk-lijst']);
  assert.equal(noteTitle({ title: '', body: '\n# Mijn titel\nrest' }), 'Mijn titel');
  assert.equal(noteTitle({ title: '', body: '' }), 'Naamloze notitie');
});
