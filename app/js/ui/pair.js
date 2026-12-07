// Dialoog: apparaat koppelen of synchroniseren met een QR-code of tekstcode.
//
//  Apparaat A: "Toon code"   -> QR met aanbod ......> Apparaat B scant
//  Apparaat B: toont antwoord-QR ...................> Apparaat A scant
//  Rechtstreekse verbinding -> (bij koppelen) 4 controle-plaatjes vergelijken -> synchroniseren.

import { $, esc, announce, openDialog, copyText, toast } from './dom.js';
import { icon } from './icons.js';
import { qrSvg, startScanner, scanImageFile } from './qr.js';
import { decodeCode, extractCode } from '../net/codec.js';

let current = null;

export function pairDialogOpen() {
  return !!current;
}

/**
 * @param {{repo, sync, fillIcons, updateBadge, renderAll}} ctx
 * @param {{mode?: 'start'|'scan'|'answer', code?: string}} opts
 */
export function openPairDialog(ctx, opts = {}) {
  if (current) current.close();
  const dlg = $('#dlg-pair');
  const { repo, sync } = ctx;
  const cleanups = new Set();
  let offer = null; // ons openstaande aanbod (als wij de code tonen)
  let session = null;
  let finished = false;

  const runCleanups = () => {
    for (const fn of cleanups) {
      try { fn(); } catch { /* */ }
    }
    cleanups.clear();
  };

  const screen = (html, { label } = {}) => {
    runCleanups();
    dlg.innerHTML = `<div class="dialog-body">
      <button type="button" class="btn btn-quiet dialog-close" data-close aria-label="Sluiten">${icon('x')}</button>
      ${html}</div>`;
    ctx.fillIcons(dlg);
    dlg.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => dlg.close(); });
    const h = dlg.querySelector('h2');
    if (h) {
      h.id = 'pair-title';
      h.setAttribute('tabindex', '-1');
      h.focus();
    }
    if (label) announce(label);
  };

  const fail = (err) => {
    const msg = typeof err === 'string' ? err : err?.message || 'Er ging iets mis.';
    const details = typeof err === 'object' && err?.details;
    screen(`<div class="big-status error"><div class="bs-icon">${icon('alert')}</div>
      <h2>${details ? 'Geen verbinding' : 'Dat lukte niet'}</h2><p>${esc(msg)}</p></div>
      ${details ? `<details class="card"><summary>Technische gegevens</summary><pre class="code-text" style="white-space:pre-wrap">${esc(details)}</pre></details>` : ''}
      <details class="card"><summary>Tips</summary><ul>
        <li>Houd op beide apparaten de app open tot het klaar is.</li>
        <li>Zet beide apparaten op hetzelfde wifi-netwerk. Werk-, school- en gastnetwerken laten apparaten vaak niet met elkaar praten: maak dan met één telefoon een hotspot en verbind het andere apparaat daarmee.</li>
        <li>Laat “Ook verbinden via internet (STUN)” aanstaan (Instellingen → Verbinding).</li>
        <li>Een code werkt maar één keer. Begin daarom opnieuw.</li></ul></details>
      <div class="dialog-actions"><button type="button" class="btn" data-close>Sluiten</button>
      <button type="button" class="btn btn-primary" id="pRetry">Opnieuw proberen</button></div>`, { label: `Mislukt: ${msg}` });
    dlg.querySelector('#pRetry').onclick = () => start();
  };

  // ---------- Stap 0: kiezen ----------

  function start() {
    offer?.cancel();
    offer = null;
    screen(`<h2>Apparaat koppelen of synchroniseren</h2>
      <p>Pak het andere apparaat erbij en open daar ook Notitiekluis. Het werkt het best als beide apparaten op hetzelfde wifi-netwerk zitten.</p>
      <div class="choice-grid">
        <button type="button" class="choice" id="pShow"><span class="ci">${icon('qr')}</span><strong>Toon een code</strong>
          <span>Begin op dit apparaat. Het andere apparaat scant de code.</span></button>
        <button type="button" class="choice" id="pScan"><span class="ci">${icon('camera')}</span><strong>Scan of plak een code</strong>
          <span>Het andere apparaat toont al een code.</span></button>
      </div>
      <p class="hint">Je kunt in beide richtingen beginnen. Notities die al op beide apparaten staan worden samengevoegd; er gaat niets verloren.</p>`);
    dlg.querySelector('#pShow').onclick = () => showOffer();
    dlg.querySelector('#pScan').onclick = () => scan('offer');
  }

  // ---------- A: code tonen ----------

  async function showOffer(existing = null) {
    if (existing) {
      offer = existing;
    } else {
      screen(`<h2>Code maken…</h2><p class="waiting"><span class="spinner"></span> Verbinding voorbereiden…</p>`);
      try {
        offer = await sync.createOffer();
      } catch (e) {
        fail(e);
        return;
      }
    }
    const native = !!window.Capacitor || !/^https?:$/.test(location.protocol);
    const link = native ? offer.code : `${location.origin}${location.pathname}#k=${offer.code}`;
    screen(`<h2>Scan deze code met je andere apparaat</h2>
      <div class="qr-wrap">
        <div class="qr-box">${qrSvg(link, { label: 'QR-code om te koppelen' })}</div>
        <div>
          <ol class="steps">
            <li><span>Open op het andere apparaat Notitiekluis → <strong>Apparaten</strong> → <strong>Scan of plak een code</strong>.${native ? '' : ' Of scan gewoon met de camera-app.'}</span></li>
            <li><span>Het andere apparaat toont dan een <strong>antwoordcode</strong>.</span></li>
            <li><span>Scan of plak die antwoordcode hier.</span></li>
          </ol>
          <div class="btn-row">
            <button type="button" class="btn btn-primary" id="pScanAnswer">${icon('camera')} Antwoordcode scannen</button>
          </div>
        </div>
      </div>
      <details class="card" style="margin-top:1rem"><summary>Kan niet scannen? Gebruik de tekstcode</summary>
        <label class="field"><span>Code voor het andere apparaat</span>
          <textarea class="code-text" readonly rows="3" id="pCode">${esc(offer.code)}</textarea></label>
        <p class="btn-row"><button type="button" class="btn btn-small" id="pCopy">${icon('copy')} Code kopiëren</button>
        ${navigator.share ? `<button type="button" class="btn btn-small" id="pShare">${icon('share')} Delen</button>` : ''}</p>
        <form id="pPasteForm"><label class="field"><span>Plak hier de antwoordcode</span>
          <textarea class="code-text" name="code" rows="3" required autocomplete="off" spellcheck="false"></textarea></label>
          <button class="btn btn-primary btn-small">Verbinden</button></form>
        <p class="hint">Je mag de code gerust via een bericht naar jezelf sturen: je controleert straks 4 plaatjes op beide schermen.</p>
      </details>`, { label: 'Code getoond. Scan deze met je andere apparaat, of kopieer de tekstcode.' });
    dlg.querySelector('#pScanAnswer').onclick = () => scan('answer');
    dlg.querySelector('#pCopy').onclick = async () => {
      if (await copyText(offer.code)) toast('Code gekopieerd.');
    };
    dlg.querySelector('#pShare')?.addEventListener('click', () => navigator.share({ title: 'Notitiekluis koppelcode', text: offer.code }).catch(() => {}));
    dlg.querySelector('#pPasteForm').onsubmit = (e) => {
      e.preventDefault();
      handleCode(e.target.code.value);
    };
  }

  // ---------- Scannen ----------

  function scan(expect) {
    screen(`<h2>${expect === 'answer' ? 'Scan de antwoordcode' : 'Scan de code van je andere apparaat'}</h2>
      <div class="scanner"><video id="pVideo" aria-label="Camerabeeld"></video></div>
      <p class="scan-status" id="pScanStatus" role="status">Camera starten…</p>
      <div class="btn-row" style="justify-content:center">
        <label class="btn" tabindex="0" role="button" id="pImgLabel">${icon('image')} Foto of screenshot kiezen<input type="file" accept="image/*" id="pImg" hidden></label>
      </div>
      <form id="pPasteForm" class="card" style="margin-top:1rem"><label class="field"><span>Of plak de code als tekst</span>
        <textarea class="code-text" name="code" rows="3" required autocomplete="off" spellcheck="false" placeholder="NK1…"></textarea></label>
        <button class="btn btn-primary btn-small">Verbinden</button></form>
      ${expect === 'answer' ? '<div class="dialog-actions"><button type="button" class="btn" id="pBack">Terug naar mijn code</button></div>' : ''}`,
    { label: 'Scannen. Richt de camera op de code, kies een foto, of plak de code als tekst.' });
    const status = dlg.querySelector('#pScanStatus');
    const video = dlg.querySelector('#pVideo');
    let stop = null;
    let handled = false;
    const onCode = (text) => {
      if (handled) return;
      if (!extractCode(text)) {
        status.textContent = 'Dit is geen Notitiekluis-code. Probeer het nog eens.';
        return;
      }
      handled = true;
      stop?.();
      handleCode(text);
    };
    startScanner(video, onCode)
      .then((s) => {
        stop = s;
        if (!dlg.open || !dlg.contains(video)) s();
        else {
          cleanups.add(s);
          status.textContent = 'Richt de camera op de QR-code.';
        }
      })
      .catch((e) => {
        status.textContent = e.name === 'NotAllowedError'
          ? 'Geen toegang tot de camera. Kies een foto of plak de code als tekst.'
          : `Camera niet beschikbaar. ${e.message || ''} Kies een foto of plak de code.`;
        dlg.querySelector('.scanner').hidden = true;
      });
    const img = dlg.querySelector('#pImg');
    img.onchange = async () => {
      if (!img.files[0]) return;
      status.textContent = 'Foto bekijken…';
      try {
        const text = await scanImageFile(img.files[0]);
        if (text) onCode(text);
        else status.textContent = 'Geen QR-code gevonden op deze foto.';
      } catch {
        status.textContent = 'Deze foto kon niet worden gelezen.';
      }
    };
    dlg.querySelector('#pImgLabel').onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        img.click();
      }
    };
    dlg.querySelector('#pPasteForm').onsubmit = (e) => {
      e.preventDefault();
      onCode(e.target.code.value);
    };
    // Het aanbod blijft geldig: toon dezelfde code opnieuw.
    dlg.querySelector('#pBack')?.addEventListener('click', () => (offer ? showOffer(offer) : start()));
  }

  async function handleCode(text) {
    let parsed;
    try {
      parsed = decodeCode(text);
    } catch (e) {
      fail(e);
      return;
    }
    const code = extractCode(text);
    if (parsed.kind === 'answer') {
      if (!offer) {
        fail('Dit is een antwoordcode. Die scan je op het apparaat dat de eerste code liet zien.');
        return;
      }
      connecting();
      try {
        const s = await offer.connect(code);
        offer = null;
        await runSession(s);
      } catch (e) {
        fail(e);
      }
    } else {
      await answer(code);
    }
  }

  // ---------- B: antwoord tonen ----------

  async function answer(code) {
    offer?.cancel();
    offer = null;
    screen(`<h2>Verbinden…</h2><p class="waiting"><span class="spinner"></span> Antwoord voorbereiden…</p>`);
    let res;
    try {
      res = await sync.answerOffer(code);
    } catch (e) {
      fail(e);
      return;
    }
    let connected = false;
    screen(`<h2>Laat je andere apparaat deze code scannen</h2>
      <div class="qr-wrap">
        <div class="qr-box">${qrSvg(res.code, { label: 'Antwoordcode' })}</div>
        <div>
          <p>Kies op het apparaat dat de eerste code liet zien: <strong>Antwoordcode scannen</strong>.</p>
          <p class="waiting" role="status"><span class="spinner"></span> Wachten op verbinding…</p>
          <div id="pSlow" hidden>
            <p class="hint">Duurt het lang? Kijk wat het andere apparaat meldt: als de verbinding daar niet lukte, staat daar uitleg waarom.</p>
            <button type="button" class="btn btn-small" id="pRestart">Opnieuw beginnen</button>
          </div>
        </div>
      </div>
      <details class="card" style="margin-top:1rem"><summary>Kan niet scannen? Gebruik de tekstcode</summary>
        <label class="field"><span>Antwoordcode</span><textarea class="code-text" readonly rows="3">${esc(res.code)}</textarea></label>
        <p class="btn-row"><button type="button" class="btn btn-small" id="pCopy">${icon('copy')} Code kopiëren</button></p>
      </details>`, { label: 'Antwoordcode getoond. Laat het andere apparaat deze scannen.' });
    dlg.querySelector('#pCopy').onclick = async () => {
      if (await copyText(res.code)) toast('Code gekopieerd.');
    };
    cleanups.add(() => { if (!connected) res.cancel(); });
    const slow = setTimeout(() => {
      const el = dlg.querySelector('#pSlow');
      if (el) el.hidden = false;
    }, 45000);
    cleanups.add(() => clearTimeout(slow));
    dlg.querySelector('#pRestart').onclick = () => start();
    try {
      const s = await res.session;
      connected = true;
      await runSession(s);
    } catch (e) {
      if (dlg.open && current === api) fail(e);
    }
  }

  function connecting() {
    screen(`<h2>Verbinden…</h2><p class="waiting" role="status"><span class="spinner"></span> Rechtstreekse verbinding maken met je andere apparaat…</p>`);
  }

  // ---------- Verbonden: controleren en synchroniseren ----------

  async function runSession(s) {
    session = s;
    connecting();
    s.addEventListener('sas', (e) => sasScreen(e.detail));
    s.addEventListener('peer', (e) => {
      if (s.mode !== 'pair') syncing(e.detail.peer);
    });
    s.addEventListener('synced', (e) => done(e.detail));
    s.addEventListener('error', (e) => { if (!finished) fail(e.detail.message); });
    s.addEventListener('closed', (e) => {
      if (!finished && current === api) fail(e.detail.reason);
    });
    await s.start();
  }

  function sasScreen({ emojis, role, peer }) {
    const words = emojis.map((x) => x.word).join(', ');
    screen(`<h2>Zie je op beide schermen dezelfde plaatjes?</h2>
      <p>Vergelijk de plaatjes met het scherm van <strong>${esc(peer.name)}</strong>. Zo weet je zeker dat je met je eigen apparaat verbindt.</p>
      <ul class="sas" aria-label="Controleplaatjes: ${esc(words)}">
        ${emojis.map((x) => `<li><span class="e" aria-hidden="true">${x.emoji}</span><span class="w">${esc(x.word)}</span></li>`).join('')}
      </ul>
      <p class="hint">${role === 'joiner'
    ? `Dit apparaat wordt toegevoegd aan de kluis van ${esc(peer.name)}. Notities die al op dit apparaat staan, blijven bewaard en komen erbij.`
    : `${esc(peer.name)} wordt toegevoegd aan jouw kluis en krijgt al je notities.`}</p>
      <div class="dialog-actions">
        <button type="button" class="btn" id="pNo">${icon('x')} Nee, anders</button>
        <button type="button" class="btn btn-primary" id="pYes">${icon('check')} Ja, ze zijn hetzelfde</button>
      </div>`, { label: `Controleer of je op beide schermen dezelfde plaatjes ziet: ${words}.` });
    dlg.querySelector('#pYes').onclick = async () => {
      if (!session.remoteSas) {
        screen(`<h2>Bijna klaar</h2><p class="waiting" role="status"><span class="spinner"></span> Bevestig nu ook op ${esc(peer.name)}.</p>`,
          { label: `Bevestig nu ook op ${peer.name}.` });
      } else {
        syncing(peer);
      }
      session.addEventListener('remote-sas', () => syncing(peer), { once: true });
      await session.confirmSas(true);
    };
    dlg.querySelector('#pNo').onclick = async () => {
      await session.confirmSas(false);
      fail('Koppeling afgebroken omdat de plaatjes niet overeenkwamen. Er is niets uitgewisseld.');
    };
  }

  function syncing(peer) {
    if (finished) return;
    screen(`<h2>Verbonden met ${esc(peer.name)}</h2>
      <p class="waiting" role="status"><span class="spinner"></span> Notities uitwisselen…</p>`, { label: `Verbonden met ${peer.name}. Notities uitwisselen.` });
  }

  function done({ stats, peer }) {
    finished = true;
    ctx.renderAll();
    setTimeout(() => {
      const s = repo.safety();
      const copies = s.total ? Math.min(...repo.notes().map((n) => repo.copiesOf(n))) : 0;
      screen(`<div class="big-status"><div class="bs-icon pop">${icon('shieldCheck')}</div>
        <h2>Klaar!</h2>
        <p><strong>${esc(peer.name)}</strong> en dit apparaat zijn bijgewerkt${session.mode === 'pair' ? ' en horen nu bij dezelfde kluis' : ''}.</p>
        ${s.total ? `<p>Je ${s.total} ${s.total === 1 ? 'notitie staat' : 'notities staan'} nu op ${copies >= 2 ? `minstens ${copies}` : 'meerdere'} apparaten.</p>` : ''}
        <p class="muted">${stats.received} ontvangen · ${stats.sent} verzonden</p>
        <p class="hint">Zolang beide apparaten de app open hebben, gaan wijzigingen direct over en weer.</p></div>
        <div class="dialog-actions"><button type="button" class="btn btn-primary" data-close>Sluiten</button></div>`,
      { label: `Klaar. Gesynchroniseerd met ${peer.name}. ${stats.received} ontvangen, ${stats.sent} verzonden.` });
    }, 250);
  }

  // ---------- Openen / sluiten ----------

  const api = {
    close: () => dlg.open && dlg.close(),
  };
  current = api;
  dlg.addEventListener('close', () => {
    runCleanups();
    offer?.cancel();
    offer = null;
    // Een geslaagde verbinding blijft open voor live synchronisatie.
    if (session && !finished && session.state !== 'live') session.close('Koppeling afgebroken');
    if (current === api) current = null;
    dlg.innerHTML = '';
  }, { once: true });

  openDialog(dlg);
  if (opts.mode === 'scan') scan('offer');
  else if (opts.mode === 'answer' && opts.code) answer(opts.code);
  else start();
  return api;
}
