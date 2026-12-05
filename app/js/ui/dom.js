// Kleine DOM-hulpjes, meldingen voor schermlezers en dialogen.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** Meld iets aan schermlezers (zonder visuele verandering). */
export function announce(text, assertive = false) {
  const el = $(assertive ? '#sr-alert' : '#sr-status');
  if (!el) return;
  el.textContent = '';
  setTimeout(() => { el.textContent = text; }, 30);
}

let toastTimer;
/** Korte melding onderin, optioneel met actieknop (bijv. "Ongedaan maken"). */
export function toast(text, { action, onAction, timeout = 5000 } = {}) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(text)}</span>${action ? `<button type="button" class="btn btn-small btn-ghost-inverse">${esc(action)}</button>` : ''}`;
  el.hidden = false;
  el.classList.add('show');
  if (action) {
    el.querySelector('button').onclick = () => {
      hide();
      onAction?.();
    };
  }
  announce(text);
  clearTimeout(toastTimer);
  function hide() {
    el.classList.remove('show');
    setTimeout(() => { el.hidden = true; }, 250);
  }
  toastTimer = setTimeout(hide, action ? Math.max(timeout, 8000) : timeout);
}

/** Open een <dialog> en geef focus terug aan het vorige element bij sluiten. */
export function openDialog(dlg) {
  const prev = document.activeElement;
  dlg.addEventListener('close', () => prev?.focus?.(), { once: true });
  if (!dlg.open) dlg.showModal();
}

/**
 * Bevestigingsvraag. Resolves met true/false (of de ingevulde tekst bij `input`).
 */
export function ask({ title, text = '', ok = 'OK', cancel = 'Annuleren', danger = false, input = null }) {
  const dlg = $('#dlg-ask');
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body">
      <h2 id="ask-title">${esc(title)}</h2>
      ${text ? `<p>${text}</p>` : ''}
      ${input ? `<label class="field"><span>${esc(input.label)}</span>
        <input name="v" type="${input.type || 'text'}" ${input.autocomplete ? `autocomplete="${input.autocomplete}"` : ''} value="${esc(input.value || '')}" ${input.required === false ? '' : 'required'} ${input.minlength ? `minlength="${input.minlength}"` : ''}></label>` : ''}
      ${input?.confirm ? `<label class="field"><span>${esc(input.confirm)}</span>
        <input name="v2" type="${input.type || 'text'}" autocomplete="new-password" required></label>
        <p class="field-error" id="ask-err" role="alert"></p>` : ''}
      <div class="dialog-actions">
        <button value="cancel" formnovalidate class="btn">${esc(cancel)}</button>
        <button value="ok" class="btn ${danger ? 'btn-danger' : 'btn-primary'}">${esc(ok)}</button>
      </div>
    </form>`;
  dlg.setAttribute('aria-labelledby', 'ask-title');
  return new Promise((resolve) => {
    const form = dlg.querySelector('form');
    form.addEventListener('submit', (e) => {
      if (e.submitter?.value !== 'ok') return;
      if (input?.confirm && form.v.value !== form.v2.value) {
        e.preventDefault();
        dlg.querySelector('#ask-err').textContent = 'De twee wachtwoorden zijn niet gelijk.';
        form.v2.focus();
      }
    });
    dlg.addEventListener('close', () => {
      const okd = dlg.returnValue === 'ok';
      resolve(input ? (okd ? form.v.value : null) : okd);
    }, { once: true });
    openDialog(dlg);
    (dlg.querySelector('input') || dlg.querySelector('.btn-primary, .btn-danger'))?.focus();
  });
}

const rtf = typeof Intl !== 'undefined' ? new Intl.RelativeTimeFormat('nl', { numeric: 'auto' }) : null;

export function timeAgo(ms) {
  if (!ms) return 'nooit';
  const diff = (ms - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 45) return 'zojuist';
  const units = [['minute', 60], ['hour', 3600], ['day', 86400], ['week', 604800], ['month', 2592000], ['year', 31536000]];
  let unit = 'minute';
  let size = 60;
  for (const [u, s] of units) if (abs >= s) { unit = u; size = s; }
  return rtf ? rtf.format(Math.round(diff / size), unit) : new Date(ms).toLocaleString('nl');
}

export function fullDate(ms) {
  return new Date(ms).toLocaleString('nl-NL', { dateStyle: 'long', timeStyle: 'short' });
}

export function download(filename, text, type = 'text/plain') {
  const blob = new Blob([text], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

export function debounce(fn, ms) {
  let t;
  const d = (...args) => {
    clearTimeout(t);
    d.pending = true;
    t = setTimeout(() => {
      d.pending = false;
      fn(...args);
    }, ms);
  };
  d.flush = (...args) => {
    if (!d.pending) return;
    clearTimeout(t);
    d.pending = false;
    fn(...args);
  };
  d.cancel = () => {
    clearTimeout(t);
    d.pending = false;
  };
  d.pending = false;
  return d;
}

export function platformInfo() {
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return { platform: 'android', name: /Mobile/i.test(ua) ? 'Android-telefoon' : 'Android-tablet', kind: 'phone' };
  if (/iPhone/i.test(ua)) return { platform: 'ios', name: 'iPhone', kind: 'phone' };
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return { platform: 'ios', name: 'iPad', kind: 'phone' };
  if (/CrOS/i.test(ua)) return { platform: 'chromeos', name: 'Chromebook', kind: 'laptop' };
  if (/Windows/i.test(ua)) return { platform: 'windows', name: 'Windows-pc', kind: 'laptop' };
  if (/Macintosh|Mac OS/i.test(ua)) return { platform: 'macos', name: 'Mac', kind: 'laptop' };
  if (/Linux/i.test(ua)) return { platform: 'linux', name: 'Linux-computer', kind: 'laptop' };
  return { platform: 'web', name: 'Mijn apparaat', kind: 'laptop' };
}

export const PLATFORM_LABEL = {
  android: 'Android', ios: 'iOS / iPadOS', chromeos: 'ChromeOS', windows: 'Windows', macos: 'macOS',
  linux: 'Linux', web: 'Webbrowser', test: 'Test',
};
