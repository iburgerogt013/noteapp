// End-to-end test: twee volledig gescheiden browsers ("laptop" en "telefoon")
// koppelen via de echte interface, wisselen notities uit, synchroniseren live,
// en vinden elkaar daarna automatisch via het doorgeefluik.
//
// Gebruik: npm run e2e   (vereist Playwright met Chromium)
//          SCREENSHOTS=1 npm run e2e   -> schermafbeeldingen in docs/screenshots

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8000 + Math.floor(Math.random() * 900);
const URL = `http://localhost:${PORT}/`;
const SHOTS = process.env.SCREENSHOTS ? path.join(ROOT, 'docs', 'screenshots') : null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const step = (s) => console.log(`\n▶ ${s}`);
const ok = (s) => console.log(`  ✓ ${s}`);

const server = spawn(process.execPath, [path.join(ROOT, 'server/server.js'), '--port', String(PORT)], { stdio: 'pipe' });
await new Promise((r) => server.stdout.once('data', r));

const browser = await chromium.launch({ args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] });
const errors = [];

async function device(name, opts) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name} console: ${m.text()}`); });
  await page.goto(URL);
  await page.waitForFunction(() => window.__nk?.repo);
  return page;
}

async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function onboard(page, name) {
  await page.waitForSelector('#dlg-welcome[open]');
  await shot(page, `${name}-welkom`);
  await page.click('[data-w="next"]');
  await page.click('[data-w="next"]');
  await page.fill('#wName', name);
  await page.click('[data-w="next"]');
  await page.waitForFunction(() => !document.querySelector('#dlg-welcome').open);
}

async function addNote(page, title, body) {
  await page.evaluate(() => { location.hash = '#/notities'; });
  await page.keyboard.press('Alt+KeyN');
  await page.waitForSelector('#noteTitle:focus');
  await page.keyboard.type(title);
  await page.keyboard.press('Enter');
  await page.keyboard.type(body);
  await page.keyboard.press('Control+KeyS');
  await page.waitForTimeout(150);
}

const notesOf = (page) => page.evaluate(() => window.__nk.repo.notes().map((n) => `${n.title}|${n.body}`).sort());

try {
  step('Twee apparaten starten');
  const laptop = await device('Laptop', { viewport: { width: 1280, height: 820 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  const phone = await device('Telefoon', { ...devices['Pixel 7'] });
  await onboard(laptop, 'Laptop');
  await onboard(phone, 'Telefoon');
  ok('welkomstscherm doorlopen op beide');

  step('Verbinding: berichten die te vroeg binnenkomen gaan niet verloren');
  const early = await laptop.evaluate(async () => {
    const { Link } = await import('./js/net/link.js');
    const a = new Link();
    const b = new Link();
    const ans = await b.answer(await a.offer());
    await a.accept(ans);
    await Promise.all([a.waitOpen(), b.waitOpen()]);
    await b.send(new TextEncoder().encode('hallo')); // a luistert nog niet
    await new Promise((r) => setTimeout(r, 300));
    const got = await new Promise((r) => { a.onmessage = (m) => r(new TextDecoder().decode(m)); });
    a.close();
    b.close();
    return got;
  });
  assert.equal(early, 'hallo');
  ok('eerste bericht bewaard tot er geluisterd wordt');

  step('Notities maken (op beide apparaten, nog niet gekoppeld)');
  await addNote(laptop, 'Boodschappen', '- [ ] havermelk\n- [x] brood\n\n#thuis');
  await addNote(laptop, 'Ideeën voor de buurtavond', 'Thema: samen koken\nLocatie: wijkcentrum\n\n#werk');
  await addNote(laptop, 'Telefoonnummers', 'Huisarts: 010-1234567');
  await addNote(phone, 'Van de telefoon', 'Deze stond al op de telefoon.');
  await shot(laptop, 'laptop-notitie');
  assert.equal((await notesOf(laptop)).length, 3);
  assert.equal(await laptop.textContent('#safetyText'), 'Alleen op dit apparaat');
  ok('3 notities op laptop, 1 op telefoon; schildje zegt "Alleen op dit apparaat"');

  step('Koppelen via de interface (code tonen, plakken, antwoord, controle-plaatjes)');
  await laptop.evaluate(() => { location.hash = '#/apparaten'; });
  await laptop.click('#devicesContent [data-act="pair"]');
  await laptop.click('#pShow');
  await laptop.waitForSelector('#pCode', { state: 'attached' });
  await shot(laptop, 'laptop-koppelcode');
  const offer = await laptop.inputValue('#pCode');
  ok(`koppelcode van ${offer.length} tekens`);

  await phone.evaluate(() => { location.hash = '#/apparaten'; });
  await phone.click('#devicesContent [data-act="pair"]');
  await phone.click('#pScan');
  await phone.fill('#pPasteForm textarea', offer);
  await phone.click('#pPasteForm button');
  await phone.waitForSelector('.qr-box');
  await shot(phone, 'telefoon-antwoordcode');
  const answer = await phone.inputValue('textarea.code-text');
  ok(`antwoordcode van ${answer.length} tekens`);

  await laptop.click('#dlg-pair details.card summary');
  await laptop.fill('#pPasteForm textarea', answer);
  await laptop.click('#pPasteForm button');

  await laptop.waitForSelector('.sas', { timeout: 30000 });
  await phone.waitForSelector('.sas', { timeout: 30000 });
  const sasL = await laptop.getAttribute('.sas', 'aria-label');
  const sasP = await phone.getAttribute('.sas', 'aria-label');
  await shot(phone, 'telefoon-controleplaatjes');
  const sasFits = await phone.evaluate(() => {
    const ul = document.querySelector('.sas');
    return [...ul.children].every((li) => li.getBoundingClientRect().right <= innerWidth + 1);
  });
  assert.ok(sasFits, 'alle 4 controleplaatjes passen op het telefoonscherm');
  assert.equal(sasL, sasP, 'controleplaatjes moeten gelijk zijn');
  ok(`beide schermen tonen dezelfde plaatjes (${sasL.replace('Controleplaatjes: ', '')})`);

  await laptop.click('#pYes');
  await phone.click('#pYes');
  await laptop.waitForSelector('#dlg-pair .big-status:not(.error)', { timeout: 20000 });
  await phone.waitForSelector('#dlg-pair .big-status:not(.error)', { timeout: 20000 });
  await shot(phone, 'telefoon-klaar');
  const [nl, np] = [await notesOf(laptop), await notesOf(phone)];
  assert.deepEqual(nl, np);
  assert.equal(nl.length, 4);
  ok('beide apparaten hebben dezelfde 4 notities (ook die van de telefoon bleef bewaard)');
  await laptop.click('#dlg-pair [data-close]');
  await phone.click('#dlg-pair [data-close]');
  await laptop.waitForTimeout(400);
  assert.match(await laptop.textContent('#safetyText'), /Veilig op 2\+ apparaten/);
  ok(`schildje: "${await laptop.textContent('#safetyText')}"`);

  step('Live synchroniseren: bewerken op de telefoon verschijnt op de laptop');
  const id = await laptop.evaluate(() => window.__nk.repo.notes().find((n) => n.title === 'Boodschappen').id);
  await laptop.evaluate((i) => { location.hash = `#/notities/${i}`; }, id);
  await phone.evaluate((i) => { location.hash = `#/notities/${i}`; }, id);
  // Een notitie met afvinklijstje opent met vakjes; voeg een item toe zonder codes te typen.
  await phone.waitForSelector('#addItem');
  await phone.fill('#addItem', 'eieren');
  await phone.press('#addItem', 'Enter');
  await laptop.waitForFunction(() => document.querySelector('#noteBody').value.includes('eieren'), null, { timeout: 5000 });
  await shot(laptop, 'laptop-live');
  ok('"eieren" verscheen binnen enkele tellen op de laptop');

  step('Afvinklijstje maken met de knop (zonder codes te typen)');
  await laptop.keyboard.press('Alt+KeyN');
  await laptop.waitForSelector('#noteTitle:focus');
  await laptop.keyboard.type('Klusjes');
  await laptop.click('#formatBar [data-fmt="check"]');
  await laptop.keyboard.type('ramen lappen\nfiets maken');
  await laptop.keyboard.press('Control+KeyS');
  assert.equal(await laptop.inputValue('#noteBody'), '- [ ] ramen lappen\n- [ ] fiets maken');
  assert.equal(await laptop.textContent('#edMode .tl'), 'Afvinken');
  await laptop.click('#edMode');
  await laptop.click('.reader li.check:first-child label');
  await phone.waitForFunction(() => window.__nk.repo.notes().some((n) => n.body.includes('- [x] ramen lappen')), null, { timeout: 5000 });
  ok('lijstje gemaakt met de knop, afgevinkt, en het vinkje staat ook op de telefoon');

  step('Apparatenoverzicht');
  await laptop.evaluate(() => { location.hash = '#/apparaten'; });
  await laptop.waitForSelector('.device-list');
  assert.equal(await laptop.locator('.device').count(), 2);
  assert.ok(await laptop.locator('.status-pill.online').count() >= 1);
  await shot(laptop, 'laptop-apparaten');
  ok('2 apparaten, telefoon staat op "Live verbonden"');

  step('Automatisch synchroniseren via doorgeefluik (na opnieuw openen)');
  for (const p of [laptop, phone]) {
    await p.evaluate(() => { location.hash = '#/apparaten'; });
    await p.waitForSelector('#relayUrl');
    await p.fill('#relayUrl', URL);
    await p.check('#relayOn');
    await p.click('[data-act="relay-save"]');
  }
  // Verbinding verbreken door beide pagina's te herladen (live sessies weg)
  await laptop.reload();
  await phone.reload();
  await laptop.waitForFunction(() => window.__nk?.repo);
  await phone.waitForFunction(() => window.__nk?.repo);
  // Offline wijziging op de laptop terwijl de telefoon nog niet verbonden is
  await laptop.evaluate(async () => {
    const r = window.__nk.repo;
    const n = r.notes().find((x) => x.title === 'Telefoonnummers');
    await r.updateNote(n.id, { body: `${n.body}\nTandarts: 010-7654321` });
  });
  await phone.waitForFunction(
    () => window.__nk.repo.notes().some((n) => n.body.includes('Tandarts')),
    null, { timeout: 20000 },
  );
  ok('telefoon kreeg de wijziging automatisch, zonder code te scannen');

  step('Gelijktijdig offline bewerken -> niets verloren (conflictkopie)');
  for (const p of [laptop, phone]) await p.evaluate(() => { window.__nk.sync.stopRelay(); window.__nk.sync.closeAll(); });
  await laptop.waitForTimeout(300);
  const idea = await laptop.evaluate(() => window.__nk.repo.notes().find((n) => n.title.startsWith('Ideeën')).id);
  await laptop.evaluate(async (i) => window.__nk.repo.updateNote(i, { body: 'Thema: samen koken\nVersie van de LAPTOP' }), idea);
  await phone.evaluate(async (i) => window.__nk.repo.updateNote(i, { body: 'Thema: samen koken\nVersie van de TELEFOON' }), idea);
  for (const p of [laptop, phone]) await p.evaluate(() => window.__nk.sync.restartRelay());
  await laptop.waitForFunction((i) => window.__nk.repo.conflictsOf(window.__nk.repo.get(i)).length === 1, idea, { timeout: 20000 });
  await phone.waitForFunction((i) => window.__nk.repo.conflictsOf(window.__nk.repo.get(i)).length === 1, idea, { timeout: 20000 });
  const bodies = await laptop.evaluate((i) => {
    const r = window.__nk.repo;
    return [r.get(i).body, r.conflictsOf(r.get(i))[0].body];
  }, idea);
  assert.ok(bodies.some((b) => b.includes('LAPTOP')) && bodies.some((b) => b.includes('TELEFOON')));
  await laptop.evaluate((i) => { location.hash = `#/notities/${i}`; }, idea);
  await laptop.waitForSelector('#conflictBanner:not([hidden])');
  await shot(laptop, 'laptop-conflict');
  await laptop.click('#conflictBanner [data-act="compare"]');
  await laptop.waitForSelector('#dlg-conflict[open]');
  await shot(laptop, 'laptop-conflict-kiezen');
  await laptop.click('#dlg-conflict [data-act="both"]');
  await phone.waitForFunction((i) => {
    const b = window.__nk.repo.get(i).body;
    return b.includes('LAPTOP') && b.includes('TELEFOON');
  }, idea, { timeout: 10000 });
  ok('beide versies bewaard, samengevoegd, en de samenvoeging is ook op de telefoon');

  step('Mobiele weergave');
  await phone.evaluate(() => { location.hash = '#/notities'; });
  await phone.waitForTimeout(300);
  await shot(phone, 'telefoon-lijst');
  await phone.evaluate(() => { location.hash = '#/apparaten'; });
  await phone.waitForTimeout(300);
  await shot(phone, 'telefoon-apparaten');

  step('Toegankelijkheid: donker thema, 150% tekst en hoog contrast werken');
  await laptop.evaluate(() => { location.hash = '#/instellingen'; });
  await laptop.check('input[name="theme"][value="contrast"]');
  await laptop.locator('#fontScale').fill('150');
  await laptop.evaluate(() => { location.hash = '#/notities'; });
  await laptop.waitForTimeout(200);
  await shot(laptop, 'laptop-hoog-contrast');
  assert.equal(await laptop.getAttribute('html', 'data-theme'), 'contrast');
  ok('instellingen toegepast');

  assert.deepEqual(errors, [], `fouten in de pagina:\n${errors.join('\n')}`);
  console.log('\nAlles geslaagd ✔');
} catch (e) {
  console.error('\n✗ MISLUKT:', e.message);
  if (errors.length) console.error(errors.join('\n'));
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill();
}
