import test from 'node:test';
import assert from 'node:assert/strict';
import { explainFailure, summarize } from '../app/js/net/diagnose.js';

const host = (addr) => ({ typ: 'host', addr, port: 5000 });
const srflx = (addr) => ({ typ: 'srflx', addr, port: 6000 });
const MDNS = '4a7f3c2e-1b2d-4e5f-8a9b-0c1d2e3f4a5b.local';

test('verschillende netwerken (wifi + 4G)', () => {
  const r = explainFailure({ cands: [host(MDNS), srflx('84.1.1.1')] }, { cands: [host(MDNS), srflx('31.2.2.2')] });
  assert.equal(r.reason, 'different-networks');
  assert.match(r.message, /hotspot/);
  assert.match(r.details, /Zelfde netwerk: nee/);
});

test('zelfde netwerk maar afgeschermd (werk/gastnetwerk)', () => {
  const r = explainFailure({ cands: [host(MDNS), srflx('84.1.1.1')] }, { cands: [host(MDNS), srflx('84.1.1.1')] });
  assert.equal(r.reason, 'isolated');
  assert.match(r.details, /Zelfde netwerk: ja/);
});

test('verborgen adressen en STUN uit', () => {
  const r = explainFailure({ cands: [host(MDNS)] }, { cands: [host(MDNS)] });
  assert.equal(r.reason, 'hidden-no-stun');
  assert.match(r.message, /STUN/);
});

test('geen netwerk', () => {
  assert.equal(explainFailure({ cands: [] }, { cands: [host('192.168.1.2')] }).reason, 'no-network');
  assert.deepEqual(summarize({ cands: [host(MDNS), host('10.0.0.2'), srflx('1.2.3.4')] }), { total: 3, hidden: 1, visible: 1, publicIps: ['1.2.3.4'] });
});
