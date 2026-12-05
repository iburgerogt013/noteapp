import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSdp, buildSdp, encodeCode, decodeCode, extractCode } from '../app/js/net/codec.js';
import {
  renderMarkdown, toggleCheckbox, continueList, toggleLinePrefix, addChecklistItem, removeCheckedItems, hasChecklist,
} from '../app/js/ui/markdown.js';

const SDP = [
  'v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
  'a=candidate:1 1 udp 2122260223 192.168.1.20 51234 typ host generation 0',
  'a=candidate:2 1 udp 2122260223 4a7f3c2e-1b2d-4e5f-8a9b-0c1d2e3f4a5b.local 51235 typ host generation 0',
  'a=candidate:3 1 udp 1686052607 84.12.3.4 61000 typ srflx raddr 192.168.1.20 rport 51234 generation 0',
  'a=candidate:4 1 tcp 1518280447 192.168.1.20 9 typ host tcptype active generation 0',
  'a=ice-ufrag:abCD', 'a=ice-pwd:0123456789abcdefghijklmn',
  `a=fingerprint:sha-256 ${Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase()).join(':')}`,
  'a=setup:actpass', 'a=mid:0', 'a=sctp-port:5000',
].join('\r\n');

test('codec: SDP -> compacte code -> SDP', () => {
  const f = parseSdp(SDP);
  assert.equal(f.cands.length, 3, 'alleen UDP-kandidaten');
  const secret = new Uint8Array(16).fill(7);
  const code = encodeCode({ kind: 'offer', secret, ...f });
  assert.ok(code.startsWith('NK1'));
  assert.ok(code.length < 200, `code is ${code.length} tekens`);
  const back = decodeCode(`https://voorbeeld.nl/app/#k=${code}`);
  assert.equal(back.kind, 'offer');
  assert.deepEqual([...back.secret], [...secret]);
  assert.equal(back.ufrag, 'abCD');
  assert.deepEqual(back.cands, f.cands);
  assert.deepEqual([...back.fp.bytes], [...f.fp.bytes]);
  const sdp = buildSdp(back);
  assert.match(sdp, /a=candidate:\d 1 udp \d+ 4a7f3c2e-1b2d-4e5f-8a9b-0c1d2e3f4a5b\.local 51235 typ host/);
  assert.match(sdp, /a=fingerprint:sha-256 00:01:02/);
});

test('codec: ongeldige codes geven een nette foutmelding', () => {
  assert.throws(() => decodeCode('hallo'), /geen geldige/);
  assert.throws(() => decodeCode('NK1AAAAAAAAAAAAAAAAAAAAAAAAAAAAA'), /versie|onvolledig/);
  assert.equal(extractCode('zie: NK1abcdefghijklmnopqrstuvwxyz0123 groet'), 'NK1abcdefghijklmnopqrstuvwxyz0123');
});

test('markdown: veilig en met afvinklijstjes', () => {
  const html = renderMarkdown('# Kop\n- [ ] melk\n- [x] brood\n<script>alert(1)</script>\n**vet** [link](javascript:alert(1))');
  assert.ok(!html.includes('<script>'), 'HTML wordt ge-escaped');
  assert.ok(!html.includes('href="javascript'), 'geen javascript-links');
  assert.match(html, /<h3>Kop<\/h3>/);
  assert.match(html, /type="checkbox" id="[^"]+" data-line="1" >/);
  assert.match(html, /data-line="2" checked/);
  assert.match(html, /<strong>vet<\/strong>/);
  assert.equal(toggleCheckbox('- [ ] a\n- [ ] b', 1, true), '- [ ] a\n- [x] b');
});

test('lijsten doortrekken met Enter', () => {
  const v = '- [x] een';
  const r = continueList(v, v.length);
  assert.equal(r.value, '- [x] een\n- [ ] ');
  const end = continueList(r.value, r.value.length);
  assert.equal(end.value, '- [x] een\n', 'lege regel beëindigt de lijst');
  assert.equal(continueList('3. drie', 7).value, '3. drie\n4. ');
  assert.equal(continueList('gewone tekst', 12), null);
});

test('knop Afvinklijstje: regels omzetten en weer terug', () => {
  let r = toggleLinePrefix('melk', 4, 4, 'check');
  assert.equal(r.value, '- [ ] melk');
  assert.equal(r.selStart, 10, 'cursor blijft achter de tekst');
  r = toggleLinePrefix('', 0, 0, 'check');
  assert.deepEqual([r.value, r.selStart], ['- [ ] ', 6]);
  r = toggleLinePrefix('melk\n- brood\n\n1. kaas', 0, 21, 'check');
  assert.equal(r.value, '- [ ] melk\n- [ ] brood\n\n- [ ] kaas', 'opsomming en nummering worden afvinkitems');
  r = toggleLinePrefix(r.value, 0, r.value.length, 'check');
  assert.equal(r.value, 'melk\nbrood\n\nkaas', 'nogmaals drukken haalt de vakjes weg');
  assert.equal(toggleLinePrefix('Titel', 2, 2, 'heading').value, '# Titel');
  assert.equal(toggleLinePrefix('a\nb', 2, 3, 'bullet').value, 'a\n- b', 'alleen de regel van de cursor');
});

test('items toevoegen en afgevinkte wissen', () => {
  assert.equal(addChecklistItem('Lijst\n- [ ] melk\n- [x] brood\n\nslot', 'kaas'), 'Lijst\n- [ ] melk\n- [x] brood\n- [ ] kaas\n\nslot');
  assert.equal(addChecklistItem('', 'eerste'), '- [ ] eerste');
  assert.equal(addChecklistItem('tekst\n\n', 'eerste'), 'tekst\n\n- [ ] eerste');
  assert.deepEqual(removeCheckedItems('- [ ] a\n- [x] b\n- [X] c'), { value: '- [ ] a', count: 2 });
  assert.equal(hasChecklist('a\n  - [x] b'), true);
  assert.equal(hasChecklist('- b'), false);
});
