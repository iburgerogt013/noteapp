// Notitiekluis – hoofdprogramma (interface).

import { Repo, noteTitle, extractTags } from './core/repo.js';
import { IdbBackend } from './core/backends.js';
import { hlcTime } from './core/hlc.js';
import { encryptBackup, decryptBackup } from './core/crypto.js';
import { SyncManager } from './net/manager.js';
import { extractCode } from './net/codec.js';
import { pingRelay } from './net/relay.js';
import {
  $, $$, esc, announce, toast, ask, openDialog, timeAgo, fullDate, download, copyText, debounce,
  platformInfo, PLATFORM_LABEL,
} from './ui/dom.js';
import { icon } from './ui/icons.js';
import {
  renderMarkdown, toggleCheckbox, continueList, toggleLinePrefix, hasChecklist, addChecklistItem, removeCheckedItems,
} from './ui/markdown.js';
import { loadSettings, saveSettings, applySettings } from './ui/settings.js';
import { openPairDialog, pairDialogOpen } from './ui/pair.js';

const VIEWS = {
  notities: 'Notities', apparaten: 'Apparaten en veiligheid', prullenbak: 'Prullenbak', instellingen: 'Instellingen', hulp: 'Hulp',
};

const state = {
  view: null,
  noteId: null,
  baseRev: null,
  query: '',
  tag: null,
  reader: false, // per notitie: afvinklijstjes openen met vakjes
  speaking: false,
};

let repo;
let sync;

export function fillIcons(root = document) {
  for (const el of $$('[data-icon]', root)) {
    if (!el.firstElementChild) el.innerHTML = icon(el.dataset.icon);
  }
}

const deviceName = (id) => (id === repo.device.id ? 'dit apparaat' : repo.deviceById(id)?.name || 'een ander apparaat');
const wordCount = (s) => (s.trim().match(/\S+/g) || []).length;
const copiesLabel = (n) => (n === 1 ? 'Alleen op dit apparaat' : `Op ${n} apparaten`);

// ====================================================================
// Opstarten
// ====================================================================

async function boot() {
  applySettings();
  fillIcons();
  const pi = platformInfo();
  try {
    repo = await Repo.open(await IdbBackend.open(), { deviceName: pi.name, platform: pi.platform });
  } catch (err) {
    document.body.innerHTML = `<div class="view-page"><h1>Notitiekluis kan niet starten</h1><p>De browser staat lokale opslag niet toe (bijvoorbeeld in privé-modus). ${esc(err.message)}</p></div>`;
    return;
  }
  sync = new SyncManager(repo, { getSettings: loadSettings });
  window.__nk = { repo, sync };

  wireStatic();
  wireRepoEvents();

  const code = extractCode(location.hash);
  if (code) history.replaceState(null, '', `${location.pathname}#/notities`);
  if (!location.hash || location.hash === '#') history.replaceState(null, '', `${location.pathname}#/notities`);
  window.addEventListener('hashchange', route);
  route();
  updateBadge();

  if (code) {
    saveSettings({ onboarded: true });
    openPairDialog(ctx(), { mode: 'answer', code });
  } else if (!loadSettings().onboarded) {
    showWelcome();
  }

  sync.restartRelay();
  window.addEventListener('online', () => sync.restartRelay());

  if ('serviceWorker' in navigator && !window.Capacitor && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  document.documentElement.classList.add('ready');
}

/** Gedeelde context voor de modules met dialogen. */
function ctx() {
  return { repo, sync, fillIcons, updateBadge, renderAll };
}

// ====================================================================
// Navigatie
// ====================================================================

function route() {
  if (extractCode(location.hash)) {
    const code = extractCode(location.hash);
    history.replaceState(null, '', `${location.pathname}#/notities`);
    openPairDialog(ctx(), { mode: 'answer', code });
  }
  if (location.hash.includes('?nieuw')) {
    // Snelkoppeling "Nieuwe notitie" vanaf het app-icoon.
    history.replaceState(null, '', `${location.pathname}#/notities`);
    setTimeout(newNote, 0);
  }
  const [, view = 'notities', ...rest] = (location.hash || '#/notities').split('/');
  const v = VIEWS[view] ? view : 'notities';
  const changed = v !== state.view;
  if (changed && state.view === 'notities') flushSave();
  state.view = v;

  for (const sec of $$('.view')) sec.hidden = sec.id !== `view-${v}`;
  for (const a of $$('.nav a')) {
    if (a.dataset.view === v) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  $('#app').dataset.view = v;

  if (v === 'notities') {
    const id = rest.length ? decodeURIComponent(rest.join('/')) : null;
    renderList();
    if (id) openNote(id);
    else closeNote();
  } else {
    closeNote(false);
    renderView(v);
  }
  document.title = `${state.view === 'notities' && state.noteId ? `${noteTitle(repo.get(state.noteId) || {})} – ` : `${VIEWS[v]} – `}Notitiekluis`;
  if (changed && state.view !== 'notities') {
    $(`#view-${v} .view-title`)?.setAttribute('tabindex', '-1');
    $(`#view-${v} .view-title`)?.focus({ preventScroll: true });
  }
}

/** Navigeren zonder te wachten op 'hashchange', zodat de focus direct goed staat. */
function go(hash) {
  if (location.hash !== hash) history.pushState(null, '', hash);
  route();
}

function renderView(v) {
  if (v === 'apparaten') renderDevices();
  if (v === 'prullenbak') renderTrash();
  if (v === 'instellingen') renderSettings();
  if (v === 'hulp') renderHelp();
}

let renderQueued = false;
function renderAll() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    updateBadge();
    if (state.view === 'notities') {
      renderList();
      if (state.noteId) renderEditorMeta();
    } else if (!document.activeElement?.closest?.('.view-page input, .view-page textarea, .view-page select')) {
      renderView(state.view);
    }
  });
}

// ====================================================================
// Veiligheidsmeter (bovenin)
// ====================================================================

function updateBadge() {
  const s = repo.safety();
  const badge = $('#safetyBadge');
  const peers = sync.connectedPeers();
  let st;
  let text;
  let label;
  if (s.devices <= 1) {
    st = 'alone';
    text = 'Alleen op dit apparaat';
    label = 'Je notities staan alleen op dit apparaat. Koppel een tweede apparaat voor een reservekopie.';
  } else if (s.onlyHere.length) {
    st = 'warn';
    text = `${s.onlyHere.length} nog niet veilig`;
    label = `${s.onlyHere.length} ${s.onlyHere.length === 1 ? 'notitie staat' : 'notities staan'} nog alleen op dit apparaat. Synchroniseer om ze veilig te stellen.`;
  } else {
    st = 'ok';
    const min = s.threePlus === s.total && s.total ? '3+' : '2+';
    text = s.total ? `Veilig op ${min} apparaten` : `${s.devices} apparaten gekoppeld`;
    label = s.total
      ? `Veilig: al je ${s.total} notities staan op minstens ${min === '3+' ? 3 : 2} apparaten.`
      : `${s.devices} apparaten gekoppeld.`;
  }
  badge.dataset.state = st;
  $('#safetyText').textContent = text;
  $('#safetyIcon').innerHTML = icon(st === 'ok' ? 'shieldCheck' : st === 'warn' ? 'shieldAlert' : 'shield');
  badge.setAttribute('aria-label', `${label} ${peers.length ? `Nu live verbonden met ${peers.map((p) => p.name).join(', ')}.` : ''} Open Apparaten en veiligheid.`);
  const dot = $('#syncDot');
  dot.hidden = !peers.length;
  dot.title = peers.length ? `Live verbonden met ${peers.map((p) => p.name).join(', ')}` : '';
}

// ====================================================================
// Notitielijst
// ====================================================================

function filteredNotes() {
  const q = state.query.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  return repo.notes().filter((n) => {
    if (state.tag && !extractTags(`${n.title} ${n.body}`).includes(state.tag)) return false;
    if (!words.length) return true;
    const hay = `${n.title}\n${n.body}`.toLowerCase();
    return words.every((w) => hay.includes(w.replace(/^#/, '#')));
  });
}

function excerpt(n) {
  const lines = (n.body || '').split('\n').map((l) => l.trim()).filter((l) => l && !/^(-{3,}|\*{3,}|```)$/.test(l));
  if (!n.title?.trim()) lines.shift();
  return lines
    .map((l) => l
      .replace(/^[-*]\s+\[[xX]\]\s*/, '☑ ')
      .replace(/^[-*]\s+\[ \]\s*/, '☐ ')
      .replace(/^[-*]\s+/, '• ')
      .replace(/^#+\s*/, '')
      .replace(/[*_`]/g, ''))
    .join(' · ')
    .slice(0, 180);
}

function renderList() {
  const list = $('#noteList');
  const all = repo.notes();
  const notes = filteredNotes();
  const focusedId = document.activeElement?.closest?.('.note-item')?.dataset.id;

  // Labels
  const counts = new Map();
  for (const n of all) for (const t of extractTags(`${n.title} ${n.body}`)) counts.set(t, (counts.get(t) || 0) + 1);
  const tags = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 14);
  if (state.tag && !counts.has(state.tag)) state.tag = null;
  $('#tagFilter').innerHTML = tags.map(([t, c]) => `<button type="button" class="chip" data-tag="${esc(t)}" aria-pressed="${state.tag === t}">#${esc(t)} <span class="sr-only">(${c} ${c === 1 ? 'notitie' : 'notities'})</span><span aria-hidden="true" class="muted">${c}</span></button>`).join('');

  list.innerHTML = notes.map((n) => {
    const copies = repo.copiesOf(n);
    const conflicts = repo.conflictsOf(n).length;
    const t = noteTitle(n);
    const when = hlcTime(n.hlc);
    return `<li><a class="note-item" href="#/notities/${encodeURIComponent(n.id)}" data-id="${esc(n.id)}" ${n.id === state.noteId ? 'aria-current="true"' : ''}>
      <span class="ni-top">${n.pinned ? `<span class="ni-pin" title="Vastgepind">${icon('pin')}<span class="sr-only">Vastgepind:</span></span>` : ''}<span class="ni-title">${esc(t)}</span></span>
      <span class="ni-excerpt">${esc(excerpt(n)) || '<span class="muted">Geen tekst</span>'}</span>
      <span class="ni-meta">
        <time datetime="${new Date(when).toISOString()}">${esc(timeAgo(when))}</time>
        <span class="copies c${Math.min(copies, 3)}">${icon(copies > 1 ? 'shieldCheck' : 'shield')}<span>${copies > 1 ? `op ${copies} apparaten` : 'alleen hier'}</span></span>
        ${n.conflictOf ? '<span class="badge">Conflictkopie</span>' : ''}
        ${conflicts ? '<span class="badge">Andere versie bewaard</span>' : ''}
      </span>
    </a></li>`;
  }).join('');

  const empty = $('#emptyList');
  if (!all.length) {
    empty.hidden = false;
    empty.innerHTML = `<div class="art" aria-hidden="true">📝</div><h2>Nog geen notities</h2>
      <p>Alles wat je hier schrijft blijft op je eigen apparaten.</p>
      <p class="btn-row" style="justify-content:center"><button type="button" class="btn btn-primary" data-act="new">${icon('plus')} Eerste notitie maken</button>
      <button type="button" class="btn" data-act="pair">${icon('qr')} Notities ophalen van een ander apparaat</button></p>`;
  } else if (!notes.length) {
    empty.hidden = false;
    empty.innerHTML = `<h2>Niets gevonden</h2><p>Geen notities met “${esc(state.query || `#${state.tag}`)}”.</p><button type="button" class="btn" data-act="clear">Zoekopdracht wissen</button>`;
  } else {
    empty.hidden = true;
  }
  const countText = state.query || state.tag ? `${notes.length} van ${all.length} notities gevonden` : `${all.length} notities`;
  if ($('#listCount').textContent !== countText) $('#listCount').textContent = countText;
  if (focusedId) $(`.note-item[data-id="${CSS.escape(focusedId)}"]`)?.focus();
}

// ====================================================================
// Editor
// ====================================================================

const save = debounce(() => saveNow(), 450);

async function saveNow({ announceIt = false } = {}) {
  save.cancel();
  const id = state.noteId;
  if (!id) return;
  const doc = repo.get(id);
  if (!doc) return;
  const title = $('#noteTitle').value;
  const body = $('#noteBody').value;
  if (title !== doc.title || body !== doc.body) {
    const out = await repo.updateNote(id, { title, body });
    if (state.noteId === id) state.baseRev = out.rev;
    if (!localStorage.getItem('nk-persist-asked')) {
      localStorage.setItem('nk-persist-asked', '1');
      navigator.storage?.persist?.().catch(() => {});
    }
  }
  setSaveState('saved');
  if (announceIt) announce('Opgeslagen');
}

function flushSave() {
  if (save.pending) saveNow();
}

function setSaveState(s) {
  const el = $('#saveState');
  if (!el) return;
  el.innerHTML = s === 'saving' ? '<span class="spinner" style="width:14px;height:14px;border-width:2px"></span> Opslaan…' : `${icon('check')} Opgeslagen op dit apparaat`;
}

function autosize() {
  const ta = $('#noteBody');
  if (state.reader) return;
  ta.style.height = 'auto';
  ta.style.height = `${Math.max(ta.scrollHeight, window.innerHeight * 0.5)}px`;
}

function openNote(id, { focus = true } = {}) {
  const doc = repo.get(id);
  if (!doc || doc.purged) {
    go('#/notities');
    return;
  }
  const switching = state.noteId !== id;
  if (switching) {
    flushSave();
    stopSpeaking();
  }
  state.noteId = id;
  $('#view-notities').classList.add('has-note');
  $('#app').classList.add('note-open');
  $('#editorEmpty').hidden = true;
  $('#editor').hidden = false;
  if (switching) {
    toggleMore(false);
    state.baseRev = doc.rev;
    $('#noteTitle').value = doc.title || '';
    $('#noteBody').value = doc.body || '';
    // Een notitie met een afvinklijstje opent meteen met echte vakjes om af te vinken.
    state.reader = hasChecklist(doc.body);
  }
  applyReaderMode();
  renderEditorMeta();
  for (const a of $$('.note-item')) {
    if (a.dataset.id === id) a.setAttribute('aria-current', 'true');
    else a.removeAttribute('aria-current');
  }
  requestAnimationFrame(autosize);
  if (switching && focus) {
    if (state.reader) $('#reader').focus();
    else if (!doc.title && !doc.body) $('#noteTitle').focus();
    else $('#noteBody').focus({ preventScroll: true });
  }
}

function closeNote(navigateFocus = true) {
  if (!state.noteId) {
    $('#view-notities').classList.remove('has-note');
    $('#app').classList.remove('note-open');
    $('#editorEmpty').hidden = false;
    $('#editor').hidden = true;
    return;
  }
  flushSave();
  stopSpeaking();
  const prev = state.noteId;
  state.noteId = null;
  $('#view-notities').classList.remove('has-note');
  $('#app').classList.remove('note-open');
  $('#editorEmpty').hidden = false;
  $('#editor').hidden = true;
  if (navigateFocus && state.view === 'notities') {
    const item = $(`.note-item[data-id="${CSS.escape(prev)}"]`);
    if (item) item.focus();
    else $('#search').focus({ preventScroll: true });
  }
}

const SHORT_LABELS = { Bewerken: 'Bewerk', Vastpinnen: 'Pin', Losmaken: 'Los', Voorlezen: 'Lees voor', Stoppen: 'Stop' };

/** Knoplabel zetten: volledig (ook voor schermlezers) en kort voor smalle schermen. */
function setTbLabel(btn, label) {
  btn.querySelector('.tl').textContent = label;
  btn.querySelector('.ts').textContent = SHORT_LABELS[label] || label;
}

/** De knop heet "Afvinken" als de notitie een afvinklijstje heeft, anders "Lezen". */
function updateModeButton() {
  const btn = $('#edMode');
  const list = hasChecklist($('#noteBody').value);
  const label = state.reader ? 'Bewerken' : list ? 'Afvinken' : 'Lezen';
  const name = state.reader ? 'pencil' : list ? 'checkSquare' : 'eye';
  btn.setAttribute('aria-pressed', String(state.reader));
  if (btn.querySelector('.tl').textContent !== label) {
    setTbLabel(btn, label);
    btn.querySelector('[data-icon]').innerHTML = icon(name);
  }
}

function applyReaderMode() {
  const doc = repo.get(state.noteId);
  updateModeButton();
  const body = $('#noteBody').value;
  $('#noteBody').hidden = state.reader;
  $('#formatBar').hidden = state.reader;
  $('#noteTitle').readOnly = state.reader;
  const reader = $('#reader');
  reader.hidden = !state.reader;
  $('#addItemForm').hidden = !state.reader;
  $('#readerActions').hidden = !state.reader || !/^\s*[-*]\s+\[[xX]\]/m.test(body);
  if (state.reader && doc) reader.innerHTML = renderMarkdown(body);
}

/** Opmaakknop: van de huidige regel(s) een afvinklijstje, opsomming of kopje maken. */
let lastField = null;
function applyFormat(kind) {
  if (state.reader || !state.noteId) return;
  const ta = $('#noteBody');
  let start = ta.selectionStart;
  let end = ta.selectionEnd;
  if (lastField !== ta) {
    // Cursor stond niet in de tekst (bijv. in de titel): begin een nieuwe regel onderaan.
    if (ta.value && !ta.value.endsWith('\n')) ta.value += '\n';
    start = ta.value.length;
    end = start;
  }
  const r = toggleLinePrefix(ta.value, start, end, kind);
  ta.value = r.value;
  ta.focus();
  ta.setSelectionRange(r.selStart, r.selEnd);
  lastField = ta;
  setSaveState('saving');
  save();
  autosize();
  updateModeButton();
  const names = { check: 'Afvinklijstje', bullet: 'Opsomming', heading: 'Kopje' };
  announce(r.removed ? `${names[kind]} weggehaald` : `${names[kind]}. Typ je tekst; Enter maakt een nieuw item.`);
}

async function addItem(text) {
  if (!text.trim() || !state.noteId) return;
  const ta = $('#noteBody');
  ta.value = addChecklistItem(ta.value, text);
  await saveNow();
  applyReaderMode();
  autosize();
  announce(`${text.trim()} toegevoegd`);
}

async function clearChecked() {
  const ta = $('#noteBody');
  const before = ta.value;
  const { value, count } = removeCheckedItems(before);
  if (!count) return;
  ta.value = value;
  await saveNow();
  applyReaderMode();
  toast(`${count} afgevinkte ${count === 1 ? 'item' : 'items'} gewist.`, {
    action: 'Ongedaan maken',
    onAction: async () => {
      ta.value = before;
      await saveNow();
      applyReaderMode();
    },
  });
}

function toggleMore(force) {
  const bar = $('#editor .editor-toolbar');
  const open = force ?? !bar.classList.contains('show-extra');
  bar.classList.toggle('show-extra', open);
  $('#edMore').setAttribute('aria-expanded', String(open));
  if (open) $('#edHistory').focus();
}

function renderEditorMeta() {
  const doc = repo.get(state.noteId);
  if (!doc) return;
  const copies = repo.copiesOf(doc);
  const when = hlcTime(doc.hlc);
  $('#edPin').setAttribute('aria-pressed', String(!!doc.pinned));
  setTbLabel($('#edPin'), doc.pinned ? 'Losmaken' : 'Vastpinnen');
  $('#editorMeta').innerHTML = `
    <span class="save-state" id="saveState">${save.pending ? '' : `${icon('check')} Opgeslagen op dit apparaat`}</span>
    <span>Bewerkt <time datetime="${new Date(when).toISOString()}" title="${esc(fullDate(when))}">${esc(timeAgo(when))}</time> op ${esc(deviceName(doc.by))}</span>
    <span class="copies c${Math.min(copies, 3)}">${icon(copies > 1 ? 'shieldCheck' : 'shield')} ${copiesLabel(copies)}</span>
    <span>${wordCount($('#noteBody').value)} woorden</span>`;
  if (save.pending) setSaveState('saving');

  // Conflict-melding
  const banner = $('#conflictBanner');
  const conflicts = repo.conflictsOf(doc);
  if (doc.conflictOf) {
    const orig = repo.get(doc.conflictOf);
    banner.hidden = false;
    banner.innerHTML = `${icon('alert')}<p><strong>Dit is een conflictkopie.</strong> ${doc.conflictReason === 'deleted'
      ? 'Deze tekst is bewerkt op het moment dat de notitie op een ander apparaat werd verwijderd. Hij is bewaard zodat er niets verloren gaat.'
      : `Deze versie is tegelijk met “${esc(noteTitle(orig || {}))}” bewerkt op ${esc(deviceName(doc.by))}.`}</p>
      <button type="button" class="btn btn-small" data-act="compare" data-id="${esc(doc.id)}">Vergelijken en kiezen</button>`;
  } else if (conflicts.length) {
    const c = conflicts[0];
    banner.hidden = false;
    banner.innerHTML = `${icon('alert')}<p><strong>Er is nog een andere versie.</strong> Deze notitie is tegelijk bewerkt op ${esc(deviceName(c.by))}. Die versie is apart bewaard; er is niets verloren.</p>
      <button type="button" class="btn btn-small" data-act="compare" data-id="${esc(c.id)}">Vergelijken en kiezen</button>`;
  } else {
    banner.hidden = true;
  }
  const trash = $('#trashBanner');
  trash.hidden = !doc.deleted;
  if (doc.deleted) {
    trash.innerHTML = `${icon('trash')}<p>Deze notitie staat in de prullenbak.</p><button type="button" class="btn btn-small" data-act="restore-open">${icon('restore')} Terugzetten</button>`;
  }
}

/** Wijziging van een ander apparaat aan de notitie die nu open staat. */
async function onOpenNoteChanged(doc, origin) {
  if (origin === 'local') return;
  if (doc.rev === state.baseRev) return;
  const title = $('#noteTitle');
  const body = $('#noteBody');
  if (save.pending && (title.value !== doc.title || body.value !== doc.body)) {
    // Je was aan het typen terwijl er een wijziging binnenkwam: bewaar de binnengekomen
    // versie als aparte kopie en sla daarna jouw tekst op. Er gaat niets verloren.
    await repo.createNote({ title: doc.title, body: doc.body }).then((copy) => repo.updateNote(copy.id, { conflictOf: doc.id, conflictReason: 'edited' }));
    await saveNow();
    toast(`Tegelijk bewerkt op ${deviceName(doc.by)}. Hun versie is apart bewaard.`);
    return;
  }
  state.baseRev = doc.rev;
  const focused = document.activeElement;
  const selStart = body.selectionStart;
  const selEnd = body.selectionEnd;
  if (title.value !== (doc.title || '')) title.value = doc.title || '';
  if (body.value !== (doc.body || '')) {
    body.value = doc.body || '';
    if (focused === body) body.setSelectionRange(Math.min(selStart, body.value.length), Math.min(selEnd, body.value.length));
    announce(`Notitie bijgewerkt vanaf ${deviceName(doc.by)}`);
  }
  applyReaderMode();
  autosize();
}

// ====================================================================
// Acties
// ====================================================================

let creating = false;
async function newNote() {
  if (creating) return; // voorkomt dubbele notities bij snel twee keer drukken
  creating = true;
  try {
    await createAndOpen();
  } finally {
    creating = false;
  }
}

async function createAndOpen() {
  flushSave();
  // Staat er een labelfilter aan? Dan krijgt de nieuwe notitie dat label alvast.
  const body = state.tag ? `\n\n#${state.tag}` : '';
  state.query = '';
  state.tag = null;
  $('#search').value = '';
  const doc = await repo.createNote({ title: '', body });
  if (state.reader) {
    state.reader = false;
  }
  go(`#/notities/${encodeURIComponent(doc.id)}`);
  announce('Nieuwe notitie. Typ een titel.');
}

async function trashOpenNote() {
  const id = state.noteId;
  if (!id) return;
  await saveNow();
  const t = noteTitle(repo.get(id));
  await repo.trashNote(id);
  go('#/notities');
  toast(`“${t}” is naar de prullenbak verplaatst.`, {
    action: 'Ongedaan maken',
    onAction: async () => {
      await repo.restoreNote(id);
      go(`#/notities/${encodeURIComponent(id)}`);
      announce('Teruggezet');
    },
  });
}

async function togglePin() {
  const doc = repo.get(state.noteId);
  if (!doc) return;
  await saveNow();
  await repo.updateNote(doc.id, { pinned: !doc.pinned });
  announce(doc.pinned ? 'Losgemaakt' : 'Vastgepind bovenaan de lijst');
}

function toggleReader() {
  if (!state.noteId) return;
  if (!state.reader) saveNow();
  state.reader = !state.reader;
  applyReaderMode();
  autosize();
  (state.reader ? $('#reader') : $('#noteBody')).focus();
  announce(state.reader ? 'Leesweergave. Afvinklijstjes zijn aan te vinken.' : 'Bewerken');
}

function stopSpeaking() {
  if (state.speaking) window.speechSynthesis?.cancel();
  state.speaking = false;
  const b = $('#edSpeak');
  if (b) {
    b.setAttribute('aria-pressed', 'false');
    setTbLabel(b, 'Voorlezen');
    b.querySelector('[data-icon]').innerHTML = icon('speaker');
  }
}

function toggleSpeak() {
  if (!('speechSynthesis' in window)) {
    toast('Voorlezen wordt door deze browser niet ondersteund.');
    return;
  }
  if (state.speaking) {
    stopSpeaking();
    return;
  }
  const text = `${$('#noteTitle').value}.\n${$('#noteBody').value}`.replace(/^\s*[-*]\s+\[[ xX]\]\s*/gm, '').replace(/[#*_`>]/g, '');
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'nl-NL';
  const voice = speechSynthesis.getVoices().find((v) => v.lang?.toLowerCase().startsWith('nl'));
  if (voice) u.voice = voice;
  u.onend = () => stopSpeaking();
  u.onerror = () => stopSpeaking();
  speechSynthesis.speak(u);
  state.speaking = true;
  const b = $('#edSpeak');
  b.setAttribute('aria-pressed', 'true');
  setTbLabel(b, 'Stoppen');
  b.querySelector('[data-icon]').innerHTML = icon('stop');
}

async function shareOpenNote() {
  const doc = repo.get(state.noteId);
  if (!doc) return;
  await saveNow();
  const title = noteTitle(doc);
  const text = `${doc.title ? `# ${doc.title}\n\n` : ''}${doc.body || ''}`;
  if (navigator.share) {
    try {
      await navigator.share({ title, text });
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
  }
  if (window.Capacitor) {
    await copyText(text);
    toast('Tekst gekopieerd. Plak hem waar je wilt.');
    return;
  }
  download(`${title.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'notitie'}.md`, text, 'text/markdown');
  toast('Opgeslagen als Markdown-bestand.');
}

async function showHistory() {
  const doc = repo.get(state.noteId);
  if (!doc) return;
  await saveNow();
  const list = await repo.history(doc.id);
  const dlg = $('#dlg-history');
  dlg.innerHTML = `<div class="dialog-body">
    <button type="button" class="btn btn-quiet dialog-close" data-close aria-label="Sluiten">${icon('x')}</button>
    <h2 id="hist-title">Eerdere versies</h2>
    <p class="muted">Versies worden alleen op dit apparaat bewaard (maximaal 50 per notitie). Terugzetten maakt een nieuwe versie; de huidige tekst blijft in deze lijst.</p>
    ${list.length ? `<ul class="versions">${list.map((v, i) => `<li>
      <div class="v-head"><strong>${esc(fullDate(v.at))}</strong><span class="muted">${esc(deviceName(v.by))}</span>
      <button type="button" class="btn btn-small" data-restore="${i}">${icon('restore')} Terugzetten</button></div>
      <pre>${esc((v.title ? `${v.title}\n` : '') + (v.body || '')).slice(0, 600)}</pre></li>`).join('')}</ul>`
    : '<p><strong>Nog geen eerdere versies.</strong> Zodra je deze notitie bewerkt, verschijnen hier automatisch tussenversies.</p>'}
    <div class="dialog-actions"><button type="button" class="btn" data-close>Sluiten</button></div></div>`;
  dlg.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => dlg.close(); });
  dlg.querySelectorAll('[data-restore]').forEach((b) => {
    b.onclick = async () => {
      const v = list[Number(b.dataset.restore)];
      repo._snapshot(repo.get(doc.id), true);
      await repo.updateNote(doc.id, { title: v.title || '', body: v.body || '' });
      $('#noteTitle').value = v.title || '';
      $('#noteBody').value = v.body || '';
      state.baseRev = repo.get(doc.id).rev;
      applyReaderMode();
      autosize();
      dlg.close();
      toast('Versie teruggezet.');
    };
  });
  openDialog(dlg);
  dlg.querySelector('h2').setAttribute('tabindex', '-1');
  dlg.querySelector('h2').focus();
}

async function showConflict(copyId) {
  await saveNow();
  const copy = repo.get(copyId);
  const orig = copy && repo.get(copy.conflictOf);
  if (!copy) return;
  const dlg = $('#dlg-conflict');
  const block = (title, d, who) => `<section><h3>${esc(title)}</h3><p class="muted">${who}</p><pre>${esc(`${d?.title ? `${d.title}\n\n` : ''}${d?.body || ''}`) || '<em>(leeg)</em>'}</pre></section>`;
  dlg.innerHTML = `<div class="dialog-body">
    <button type="button" class="btn btn-quiet dialog-close" data-close aria-label="Sluiten">${icon('x')}</button>
    <h2 id="conf-title">Twee versies van dezelfde notitie</h2>
    <p>Deze notitie is op twee apparaten bewerkt voordat ze elkaar hadden gezien. Beide versies zijn bewaard. Kies wat je wilt houden:</p>
    <div class="compare">
      ${block('Huidige versie', orig, orig ? `bewerkt ${esc(timeAgo(hlcTime(orig.hlc)))} op ${esc(deviceName(orig.by))}${orig.deleted ? ' — staat in de prullenbak' : ''}` : 'niet meer aanwezig')}
      ${block('Andere versie', copy, `bewerkt ${esc(timeAgo(hlcTime(copy.hlc)))} op ${esc(deviceName(copy.by))}`)}
    </div>
    <div class="dialog-actions">
      <button type="button" class="btn" data-act="dismiss">${icon('trash')} Andere versie weggooien</button>
      <button type="button" class="btn" data-act="both">${icon('merge')} Beide bewaren in één notitie</button>
      <button type="button" class="btn btn-primary" data-act="theirs">${icon('check')} Andere versie gebruiken</button>
    </div>
    <p class="hint">Weggegooide versies staan nog in de prullenbak en de vorige tekst blijft in “Versies”.</p></div>`;
  dlg.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => dlg.close(); });
  dlg.querySelectorAll('[data-act]').forEach((b) => {
    b.onclick = async () => {
      const action = b.dataset.act;
      if (orig) repo._snapshot(orig, true);
      const result = await repo.resolveConflict(copyId, action);
      dlg.close();
      toast(action === 'dismiss' ? 'Andere versie naar de prullenbak.' : action === 'both' ? 'Beide versies samengevoegd.' : 'Andere versie gebruikt.');
      const target = result || orig;
      if (target) {
        state.noteId = null;
        go(`#/notities/${encodeURIComponent(target.id)}`);
      } else go('#/notities');
    };
  });
  openDialog(dlg);
  dlg.querySelector('h2').setAttribute('tabindex', '-1');
  dlg.querySelector('h2').focus();
}

// ====================================================================
// Apparaten en veiligheid
// ====================================================================

function ringSvg(s) {
  const total = s.total || 1;
  const r = 46;
  const C = 2 * Math.PI * r;
  const segs = [
    [s.threePlus, 'var(--ok)'],
    [s.two, 'var(--accent)'],
    [s.onlyHere.length, 'var(--warn)'],
  ];
  let off = 0;
  const arcs = segs.map(([n, color]) => {
    if (!n) return '';
    const len = (n / total) * C;
    const a = `<circle cx="56" cy="56" r="${r}" fill="none" stroke="${color}" stroke-width="12" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 56 56)"/>`;
    off += len;
    return a;
  }).join('');
  const safe = s.total - s.onlyHere.length;
  return `<svg class="ring" viewBox="0 0 112 112" aria-hidden="true">
    <circle class="ring-bg" cx="56" cy="56" r="${r}" fill="none" stroke-width="12"/>${arcs}
    <text x="56" y="54" text-anchor="middle" font-size="24" font-weight="800">${s.total ? Math.round((safe / s.total) * 100) : 0}%</text>
    <text x="56" y="72" text-anchor="middle" font-size="11" fill="currentColor" opacity=".7">veilig</text></svg>`;
}

function renderDevices() {
  const s = repo.safety();
  const settings = loadSettings();
  const connected = new Set(sync.connectedPeers().map((p) => p.id));
  const devices = repo.devices();
  const active = devices.filter((d) => !d.revoked);
  let heroCls = 'ok';
  let lead;
  let sub;
  if (active.length <= 1) {
    heroCls = 'warn';
    lead = 'Je notities staan nu alleen op dit apparaat.';
    sub = 'Gaat dit apparaat kapot of raak je het kwijt, dan ben je ze kwijt. Koppel een tweede apparaat (bijvoorbeeld je telefoon of laptop): dan houden ze elkaar automatisch bij.';
  } else if (s.onlyHere.length) {
    heroCls = 'warn';
    lead = `${s.onlyHere.length} van ${s.total} ${s.total === 1 ? 'notitie staat' : 'notities staan'} nog alleen op dit apparaat.`;
    sub = 'Synchroniseer met een ander apparaat om ze veilig te stellen.';
  } else {
    lead = s.total ? `Al je ${s.total} notities staan op minstens ${s.threePlus === s.total ? 3 : 2} apparaten.` : `${active.length} apparaten gekoppeld.`;
    sub = 'Raak je een apparaat kwijt, dan staan je notities nog op de andere. Verwijder het verloren apparaat hieronder, zodat het niet meer kan synchroniseren.';
  }

  $('#devicesContent').innerHTML = `
    <section class="hero ${heroCls}" aria-labelledby="hero-lead">
      ${ringSvg(s)}
      <div>
        <p class="lead" id="hero-lead">${esc(lead)}</p>
        <p>${esc(sub)}</p>
        ${s.total ? `<ul class="legend" aria-label="Verdeling">
          <li><i style="background:var(--ok)"></i>${s.threePlus} op 3 of meer apparaten</li>
          <li><i style="background:var(--accent)"></i>${s.two} op 2 apparaten</li>
          <li><i style="background:var(--warn)"></i>${s.onlyHere.length} alleen hier</li></ul>` : ''}
      </div>
    </section>
    <p class="btn-row"><button type="button" class="btn btn-primary" data-act="pair">${icon('qr')} Apparaat koppelen of synchroniseren</button></p>

    <h2 class="section-title">Jouw apparaten (${active.length})</h2>
    <ul class="device-list">
      ${devices.map((d) => {
        const self = d.deviceId === repo.device.id;
        const peer = repo.peers[d.deviceId];
        const cov = self ? null : repo.peerCoverage(d.deviceId);
        const kind = ['android', 'ios'].includes(d.platform) ? 'phone' : 'laptop';
        const online = connected.has(d.deviceId);
        return `<li class="device ${d.revoked ? 'revoked' : ''}">
          <span class="device-icon">${icon(kind)}</span>
          <span class="device-name">${esc(d.name)}
            ${self ? '<span class="status-pill self">Dit apparaat</span>' : ''}
            ${online ? '<span class="status-pill online">Live verbonden</span>' : ''}
            ${d.revoked ? '<span class="status-pill gone">Verwijderd</span>' : ''}</span>
          <span class="device-sub">${esc(PLATFORM_LABEL[d.platform] || d.platform || '')}
            ${self ? ` · ${s.total} notities` : d.revoked ? ` · verwijderd ${esc(timeAgo(d.revokedAt))}` : ` · laatst gesynchroniseerd: ${esc(peer?.lastSync ? timeAgo(peer.lastSync) : 'nog niet vanaf dit apparaat')}`}</span>
          ${cov && !d.revoked ? `<span class="device-sub">${cov.have} van ${cov.total} notities actueel
            <span class="cov" role="img" aria-label="${cov.total ? Math.round((cov.have / cov.total) * 100) : 100}% actueel"><span style="width:${cov.total ? (cov.have / cov.total) * 100 : 100}%"></span></span></span>` : ''}
          ${d.revoked ? '' : `<span class="device-actions">
            <button type="button" class="btn btn-small" data-act="rename-device" data-id="${esc(d.deviceId)}">${icon('pencil')} Naam wijzigen</button>
            ${self ? '' : `<button type="button" class="btn btn-small" data-act="revoke" data-id="${esc(d.deviceId)}">${icon('x')} Kwijt of weg? Verwijderen</button>`}
          </span>`}
        </li>`;
      }).join('')}
    </ul>

    <h2 class="section-title">Automatisch synchroniseren</h2>
    <div class="card">
      <p>Zonder extra's synchroniseer je door een code te scannen. Wil je dat je apparaten elkaar <strong>vanzelf</strong> vinden zodra ze online zijn? Gebruik dan een <strong>doorgeefluik</strong>.</p>
      <p class="hint">Het doorgeefluik geeft alleen versleutelde “hier ben ik”-berichtjes door. Je notities gaan er nooit doorheen en het kan niets lezen. Je kunt er zelf één draaien met <code>npm start</code> (zie Hulp).</p>
      <label class="switch"><span class="switch-text"><span>Automatisch synchroniseren via doorgeefluik</span><small id="relayStatus">${relayStatusText()}</small></span>
        <input type="checkbox" id="relayOn" ${settings.relayOn ? 'checked' : ''}></label>
      <label class="field"><span>Adres van het doorgeefluik</span>
        <input type="url" id="relayUrl" inputmode="url" placeholder="https://notities.voorbeeld.nl" value="${esc(settings.relayUrl)}" autocomplete="off" spellcheck="false">
        <small>Vul op al je apparaten hetzelfde adres in.</small></label>
      <p class="btn-row"><button type="button" class="btn btn-small" data-act="relay-save">${icon('check')} Opslaan</button>
        <button type="button" class="btn btn-small" data-act="relay-test">${icon('wifi')} Test verbinding</button></p>
    </div>

    <h2 class="section-title">Goed om te weten</h2>
    <details class="card"><summary>Wat gebeurt er als ik een apparaat kwijtraak?</summary>
      <ol class="steps">
        <li><span>Je notities staan nog op je andere apparaten: daar hoef je niets voor te doen.</span></li>
        <li><span>Kies hierboven bij het verloren apparaat <strong>“Kwijt of weg? Verwijderen”</strong>. Je andere apparaten weigeren het daarna.</span></li>
        <li><span>Nieuw apparaat? Koppel het met een code. Het krijgt alle notities van je andere apparaten.</span></li>
      </ol>
      <p class="hint">Tip: zet op je apparaten een schermvergrendeling. Dan kan een vinder je notities niet openen.</p>
    </details>
    <details class="card"><summary>Hoe worden mijn notities beschermd?</summary>
      <ul>
        <li>Notities worden alleen opgeslagen in de app op je eigen apparaten. Er is geen account en geen cloud.</li>
        <li>Apparaten praten rechtstreeks met elkaar via een versleutelde verbinding (WebRTC/DTLS). Daarbinnen is elk bericht nog eens versleuteld met AES-256-GCM.</li>
        <li>Elk apparaat heeft een eigen digitale sleutel. Bij koppelen controleer je 4 plaatjes op beide schermen, zodat niemand ertussen kan zitten.</li>
        <li>Wordt een notitie op twee apparaten tegelijk bewerkt, dan worden beide versies bewaard. Er gaat niets verloren.</li>
        <li>Wil je ook een reservekopie buiten je apparaten? Maak bij Instellingen een met een wachtwoord versleutelde back-up.</li>
      </ul>
    </details>
    <details class="card"><summary>Naam van je kluis</summary>
      <p class="hint">Alle gekoppelde apparaten delen één kluis.</p>
      <label class="field"><span>Naam</span><input type="text" id="vaultName" value="${esc(repo.vault.name)}"></label>
      <button type="button" class="btn btn-small" data-act="vault-rename">Opslaan</button>
    </details>`;
}

function relayStatusText() {
  const st = sync.relayStatus;
  if (st === 'verbonden') return 'Verbonden met het doorgeefluik. Je apparaten vinden elkaar automatisch.';
  if (st === 'verbinden') return 'Bezig met verbinden…';
  return 'Uit';
}

// ====================================================================
// Prullenbak
// ====================================================================

function renderTrash() {
  const notes = repo.notes({ deleted: true });
  $('#trashContent').innerHTML = notes.length ? `
    <p class="muted">Notities in de prullenbak worden ook op je andere apparaten in de prullenbak gezet. Je kunt ze altijd terugzetten.</p>
    <p class="btn-row"><button type="button" class="btn" data-act="empty-trash">${icon('trash')} Prullenbak legen</button></p>
    <ul class="note-list">${notes.map((n) => `<li class="card" style="margin:0">
      <strong>${esc(noteTitle(n))}</strong>
      <p class="muted" style="margin:.2rem 0 .6rem">${esc(excerpt(n)).slice(0, 140) || 'Geen tekst'} · verwijderd ${esc(timeAgo(n.trashedAt || hlcTime(n.hlc)))}</p>
      <span class="btn-row"><button type="button" class="btn btn-small" data-act="restore" data-id="${esc(n.id)}">${icon('restore')} Terugzetten</button>
      <button type="button" class="btn btn-small btn-quiet" data-act="purge" data-id="${esc(n.id)}">Definitief verwijderen</button></span></li>`).join('')}</ul>`
    : `<div class="empty"><div class="art" aria-hidden="true">🗑️</div><h2>De prullenbak is leeg</h2></div>`;
}

// ====================================================================
// Instellingen
// ====================================================================

function renderSettings() {
  const s = loadSettings();
  const radio = (name, value, label) => `<label class="radio-card"><input type="radio" name="${name}" value="${value}" ${s[name] === value ? 'checked' : ''}>${label}</label>`;
  const sw = (id, label, hint, checked) => `<label class="switch"><span class="switch-text"><span>${label}</span>${hint ? `<small>${hint}</small>` : ''}</span><input type="checkbox" id="${id}" ${checked ? 'checked' : ''}></label>`;
  $('#settingsContent').innerHTML = `
    <section class="card" aria-labelledby="set-view">
      <h2 id="set-view">Weergave en toegankelijkheid</h2>
      <fieldset><legend>Kleuren</legend><div class="radio-row">
        ${radio('theme', 'system', 'Zoals het apparaat')}${radio('theme', 'light', 'Licht')}${radio('theme', 'dark', 'Donker')}${radio('theme', 'contrast', 'Hoog contrast')}
      </div></fieldset>
      <label class="field"><span>Tekstgrootte: <output id="fontOut">${s.fontScale}%</output></span>
        <input type="range" id="fontScale" min="80" max="200" step="10" value="${s.fontScale}" aria-describedby="fontPreview"></label>
      <p class="preview-text" id="fontPreview">Voorbeeld: zo ziet de tekst van je notities eruit.</p>
      ${sw('setWide', 'Ruime regelafstand', 'Meer ruimte tussen regels.', s.spacing === 'wide')}
      ${sw('setReadable', 'Extra leesbare letters', 'Duidelijker lettertype met meer ruimte tussen letters en woorden. Prettig bij dyslexie.', s.readable)}
      ${sw('setMotion', 'Minder beweging', 'Zet animaties uit.', s.motion === 'reduce')}
      ${sw('setBig', 'Grotere knoppen', 'Makkelijker aan te tikken.', s.bigTargets)}
    </section>

    <section class="card" aria-labelledby="set-device">
      <h2 id="set-device">Dit apparaat</h2>
      <label class="field"><span>Naam van dit apparaat</span><input type="text" id="devName" value="${esc(repo.device.name)}" maxlength="60">
        <small>Deze naam zien je andere apparaten.</small></label>
      <button type="button" class="btn btn-small" data-act="dev-rename">Opslaan</button>
    </section>

    <section class="card" aria-labelledby="set-backup">
      <h2 id="set-backup">Back-up en export</h2>
      <p>Je notities staan al op al je gekoppelde apparaten. Wil je daarnaast een reservekopie op een USB-stick of elders? Maak dan een back-up die met jouw wachtwoord is versleuteld.</p>
      <p class="btn-row">
        <button type="button" class="btn" data-act="backup">${icon('lock')} Versleutelde back-up maken</button>
        <label class="btn" tabindex="0" role="button" id="restoreLabel">${icon('upload')} Back-up terugzetten<input type="file" id="restoreFile" accept=".nkbackup,.json,application/json" hidden></label>
        <button type="button" class="btn" data-act="export-md">${icon('download')} Exporteren als tekst (Markdown)</button>
      </p>
      <p class="hint">Terugzetten voegt de notities uit de back-up samen met wat er al is. Er wordt niets overschreven of weggegooid.</p>
    </section>

    <section class="card" aria-labelledby="set-net">
      <h2 id="set-net">Verbinding</h2>
      ${sw('setStun', 'Ook verbinden via internet (STUN)', 'Nodig als je apparaten niet op hetzelfde wifi-netwerk zitten. Er wordt dan alleen je internetadres opgevraagd bij een openbare STUN-server; je notities gaan daar niet langs. Laat dit aan: zonder STUN kunnen telefoons elkaar vaak niet vinden, ook niet op hetzelfde wifi-netwerk.', s.stun !== false)}
    </section>

    <section class="card" aria-labelledby="set-storage">
      <h2 id="set-storage">Opslag</h2>
      <p id="storageInfo" class="muted">Bezig met controleren…</p>
      <button type="button" class="btn btn-small" data-act="persist">Vraag om permanente opslag</button>
    </section>

    <section class="card" aria-labelledby="set-danger">
      <h2 id="set-danger">Alles van dit apparaat wissen</h2>
      <p>Wist alle notities en sleutels van <strong>dit</strong> apparaat. Je andere apparaten houden hun notities. Gebruik dit als je dit apparaat weggeeft of verkoopt.</p>
      <button type="button" class="btn btn-danger" data-act="wipe">Dit apparaat wissen</button>
    </section>`;
  updateStorageInfo();
}

async function updateStorageInfo() {
  const el = $('#storageInfo');
  if (!el) return;
  const parts = [];
  try {
    const persisted = await navigator.storage?.persisted?.();
    parts.push(persisted ? 'Permanente opslag staat aan: de browser ruimt je notities niet zomaar op.' : 'Permanente opslag staat nog niet aan. Installeer de app of vraag erom, zodat de browser je notities niet opruimt bij weinig ruimte.');
    const est = await navigator.storage?.estimate?.();
    if (est?.usage) parts.push(`In gebruik: ${(est.usage / 1024 / 1024).toFixed(1)} MB.`);
  } catch { /* niet beschikbaar */ }
  el.textContent = parts.join(' ') || 'Geen informatie beschikbaar in deze browser.';
}

// ====================================================================
// Hulp
// ====================================================================

const SHORTCUTS = [
  ['Alt + N', 'Nieuwe notitie'],
  ['/ of Ctrl + K', 'Zoeken'],
  ['Ctrl + S', 'Nu opslaan (gebeurt ook automatisch)'],
  ['Alt + R', 'Wisselen tussen lezen en bewerken'],
  ['Alt + P', 'Notitie vastpinnen of losmaken'],
  ['Alt + L', 'Notitie voorlezen / stoppen'],
  ['Esc', 'Terug naar de lijst'],
  ['↑ en ↓ in de lijst', 'Naar vorige / volgende notitie'],
  ['Alt + 1 … 5', 'Naar Notities, Apparaten, Prullenbak, Instellingen, Hulp'],
  ['?', 'Dit overzicht van sneltoetsen'],
];

function shortcutsTable() {
  return `<table class="keys-table"><caption class="sr-only">Sneltoetsen</caption><tbody>${SHORTCUTS.map(([k, d]) => `<tr><th scope="row">${k.split(' ').map((p) => (['+', 'of', '…', 'en', 'in', 'de', 'lijst'].includes(p) ? ` ${p} ` : `<kbd>${esc(p)}</kbd>`)).join('')}</th><td>${esc(d)}</td></tr>`).join('')}</tbody></table>
  <p class="hint">Op een Mac: gebruik <kbd>⌘</kbd> in plaats van <kbd>Ctrl</kbd> en <kbd>⌥ Option</kbd> in plaats van <kbd>Alt</kbd>.</p>`;
}

function renderHelp() {
  $('#helpContent').innerHTML = `
    <section class="card"><h2>Hoe werkt Notitiekluis?</h2>
      <ol class="steps">
        <li><span><strong>Schrijf</strong> je notities. Ze worden direct opgeslagen, alleen op dit apparaat.</span></li>
        <li><span><strong>Koppel</strong> een tweede apparaat via <a href="#/apparaten">Apparaten</a>: toon een code op het ene apparaat en scan hem met het andere. Controleer de 4 plaatjes.</span></li>
        <li><span>Daarna houden je apparaten elkaar <strong>rechtstreeks</strong> bij, zonder cloud. Raak je er één kwijt, dan staan je notities nog op de andere.</span></li>
      </ol>
      <p>Het schildje bij elke notitie laat zien op hoeveel apparaten die notitie staat.</p>
    </section>
    <section class="card"><h2>Schrijven</h2>
      <ul>
        <li><strong>Afvinklijstje maken:</strong> tik in een notitie op <strong>Afvinklijstje</strong> (onder de knoppen bovenin). Typ het eerste item en druk op Enter voor het volgende. Druk twee keer op Enter om de lijst te stoppen.</li>
        <li><strong>Afvinken:</strong> tik bovenin op <strong>Afvinken</strong>. Je ziet dan echte vakjes. Daar kun je ook nieuwe items toevoegen en afgevinkte items in één keer wissen. Met <strong>Bewerken</strong> ga je terug.</li>
        <li><strong>Opsomming</strong> en <strong>Kopje</strong> werken op dezelfde manier. Heb je meerdere regels geselecteerd, dan worden ze allemaal omgezet.</li>
        <li><code>#werk</code> geeft een label. Klik op een label boven de lijst om te filteren.</li>
        <li>Voor wie het leuk vindt: je kunt ook typen. <code>- [ ] </code> is een afvinkitem, <code># </code> een kopje, <code>**vet**</code> en <code>*schuin*</code> werken ook.</li>
        <li>Inspreken? Gebruik de microfoon van het toetsenbord van je telefoon of de dicteerfunctie van je computer.</li>
      </ul>
    </section>
    <section class="card"><h2>Installeren als app</h2>
      <ul>
        <li><strong>Android:</strong> open in Chrome, tik op ⋮ en kies <em>App installeren</em>. Of installeer de Android-app (APK).</li>
        <li><strong>iPhone/iPad:</strong> open in Safari, tik op Delen en kies <em>Zet op beginscherm</em>.</li>
        <li><strong>Windows, macOS, Linux, ChromeOS:</strong> open in Chrome of Edge en klik op het installatie-icoon in de adresbalk.</li>
      </ul>
      <p class="hint">Geïnstalleerd werkt de app ook zonder internet.</p>
    </section>
    <section class="card"><h2>Sneltoetsen</h2>${shortcutsTable()}</section>
    <section class="card"><h2>Synchroniseren lukt niet?</h2>
      <ul>
        <li>Zorg dat beide apparaten tegelijk de app open hebben, het liefst op hetzelfde wifi-netwerk.</li>
        <li>Sommige bedrijfs- of gastnetwerken blokkeren rechtstreekse verbindingen. Probeer een ander netwerk of de hotspot van je telefoon.</li>
        <li>Lukt scannen niet? Gebruik <em>Code kopiëren</em> en stuur de code via een bericht naar jezelf. Dat is veilig: je controleert daarna de 4 plaatjes.</li>
      </ul>
    </section>
    <section class="card"><h2>Zelf een doorgeefluik draaien</h2>
      <p>Op een computer of server met Node.js: <code>npm start</code> in de map van de app. Vul daarna op al je apparaten het adres in bij <a href="#/apparaten">Apparaten → Automatisch synchroniseren</a>. Gebruik HTTPS als je het via internet bereikbaar maakt.</p>
    </section>
    <section class="card"><h2>Privacy</h2>
      <p>Notitiekluis heeft geen account, geen cloud en geen tracking. Je notities staan alleen in de opslag van de app op je eigen apparaten.</p>
      <p class="hint">Versie 1.0 · open source</p>
    </section>`;
}

function showShortcuts() {
  const dlg = $('#dlg-keys');
  dlg.innerHTML = `<div class="dialog-body"><button type="button" class="btn btn-quiet dialog-close" data-close aria-label="Sluiten">${icon('x')}</button>
    <h2 id="keys-title">Sneltoetsen</h2>${shortcutsTable()}<div class="dialog-actions"><button type="button" class="btn btn-primary" data-close>Sluiten</button></div></div>`;
  dlg.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => dlg.close(); });
  openDialog(dlg);
}

// ====================================================================
// Welkom
// ====================================================================

const WELCOME_ART = `<svg viewBox="0 0 330 150" aria-hidden="true">
  <g fill="none" stroke="var(--accent)" stroke-width="3" stroke-dasharray="6 7" stroke-linecap="round">
    <path d="M95 60 L165 40 L235 60"/><path d="M95 95 L235 95"/></g>
  <g fill="var(--surface)" stroke="var(--ink)" stroke-width="3">
    <rect x="30" y="45" width="70" height="60" rx="8"/><path d="M20 112h90"/>
    <rect x="145" y="10" width="40" height="70" rx="8"/>
    <rect x="240" y="40" width="62" height="80" rx="9"/></g>
  <g fill="var(--accent)"><rect x="42" y="58" width="40" height="5" rx="2"/><rect x="42" y="70" width="30" height="5" rx="2"/><rect x="42" y="82" width="36" height="5" rx="2"/>
    <rect x="153" y="24" width="24" height="4" rx="2"/><rect x="153" y="34" width="18" height="4" rx="2"/><rect x="153" y="44" width="22" height="4" rx="2"/>
    <rect x="252" y="55" width="36" height="5" rx="2"/><rect x="252" y="67" width="28" height="5" rx="2"/><rect x="252" y="79" width="32" height="5" rx="2"/></g>
  <g transform="translate(150 105)"><path d="M15 0 3 5v8c0 7 5 12 12 14 7-2 12-7 12-14V5z" fill="var(--ok-bg)" stroke="var(--ok)" stroke-width="2.5"/><path d="m10 13 4 4 7-8" fill="none" stroke="var(--ok)" stroke-width="2.5" stroke-linecap="round"/></g>
</svg>`;

function showWelcome() {
  const dlg = $('#dlg-welcome');
  const pi = platformInfo();
  let step = 0;
  const steps = [
    () => `<h2 id="welcome-title">Welkom bij Notitiekluis</h2>
      <div class="welcome-art">${WELCOME_ART}</div>
      <p><strong>Je notities staan alleen op jouw eigen apparaten.</strong> Geen cloud, geen account, niemand die meeleest.</p>
      <p>Je apparaten houden elkaar rechtstreeks bij. Raak je er één kwijt, dan staan je notities nog op de andere.</p>`,
    () => `<h2 id="welcome-title">Zo blijven je notities veilig</h2>
      <ol class="steps">
        <li><span>Schrijf op dit apparaat. Alles wordt meteen bewaard.</span></li>
        <li><span>Koppel een tweede apparaat met een QR-code (bij <strong>Apparaten</strong>).</span></li>
        <li><span>Het <strong>schildje</strong> bovenin vertelt je altijd of je notities op meer dan één apparaat staan.</span></li>
      </ol>`,
    () => `<h2 id="welcome-title">Hoe heet dit apparaat?</h2>
      <p>Zo herken je het straks in de lijst van je apparaten.</p>
      <label class="field"><span>Naam</span><input type="text" id="wName" value="${esc(repo.device.name === pi.name ? pi.name : repo.device.name)}" maxlength="60"></label>`,
  ];
  const render = () => {
    dlg.innerHTML = `<form method="dialog" class="dialog-body">${steps[step]()}
      <div class="dots" aria-hidden="true">${steps.map((_, i) => `<span class="${i === step ? 'on' : ''}"></span>`).join('')}</div>
      <p class="sr-only">Stap ${step + 1} van ${steps.length}</p>
      <div class="dialog-actions">
        ${step === steps.length - 1 ? `<button type="button" class="btn" data-w="pair">${icon('qr')} Ik heb al notities op een ander apparaat</button>` : `<button type="button" class="btn btn-quiet" data-w="skip">Overslaan</button>`}
        <button type="submit" class="btn btn-primary" data-w="next">${step === steps.length - 1 ? 'Begin met schrijven' : 'Volgende'}</button>
      </div></form>`;
    fillIcons(dlg);
    dlg.querySelector('form').onsubmit = async (e) => {
      e.preventDefault();
      if (step < steps.length - 1) {
        step++;
        render();
      } else {
        await finish();
        dlg.close();
        $('#newNote').offsetParent ? $('#newNote').focus() : $('#fab').focus();
      }
    };
    dlg.querySelector('[data-w="skip"]')?.addEventListener('click', () => {
      step = steps.length - 1;
      render();
    });
    dlg.querySelector('[data-w="pair"]')?.addEventListener('click', async () => {
      await finish();
      dlg.close();
      openPairDialog(ctx(), { mode: 'scan' });
    });
    const h = dlg.querySelector('h2');
    h.setAttribute('tabindex', '-1');
    (dlg.querySelector('#wName') || h).focus();
  };
  const finish = async () => {
    const name = dlg.querySelector('#wName')?.value.trim();
    if (name && name !== repo.device.name) await repo.renameDevice(repo.device.id, name);
    saveSettings({ onboarded: true });
  };
  dlg.addEventListener('cancel', () => saveSettings({ onboarded: true }), { once: true });
  render();
  openDialog(dlg);
}

// ====================================================================
// Back-up
// ====================================================================

async function makeBackup() {
  const pw = await ask({
    title: 'Versleutelde back-up maken',
    text: 'Kies een wachtwoord. Je hebt het nodig om de back-up terug te zetten. <strong>Zonder wachtwoord kan niemand de back-up openen, ook wij niet.</strong>',
    ok: 'Back-up maken',
    input: { label: 'Wachtwoord (minstens 8 tekens)', type: 'password', minlength: 8, autocomplete: 'new-password', confirm: 'Herhaal wachtwoord' },
  });
  if (!pw) return;
  toast('Back-up wordt versleuteld…');
  const file = await encryptBackup(pw, repo.backupPayload());
  const text = JSON.stringify(file);
  const name = `notitiekluis-${new Date().toISOString().slice(0, 10)}.nkbackup`;
  if (window.Capacitor) {
    await copyText(text);
    toast('Back-up gekopieerd. Plak hem in een bestand of bericht aan jezelf.');
  } else {
    download(name, text, 'application/json');
    toast(`Back-up opgeslagen als ${name}.`);
  }
}

async function restoreBackup(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    toast('Dit bestand is geen geldige back-up.');
    return;
  }
  const pw = await ask({ title: 'Back-up terugzetten', text: 'Vul het wachtwoord van deze back-up in.', ok: 'Terugzetten', input: { label: 'Wachtwoord', type: 'password', autocomplete: 'current-password' } });
  if (!pw) return;
  try {
    const payload = await decryptBackup(pw, data);
    const n = await repo.importPayload(payload);
    toast(n ? `${n} ${n === 1 ? 'notitie' : 'notities'} teruggezet of bijgewerkt.` : 'Alles uit de back-up stond er al.');
  } catch (e) {
    toast(e.message);
  }
}

// ====================================================================
// Gebeurtenissen
// ====================================================================

function wireRepoEvents() {
  repo.addEventListener('change', (e) => {
    const { doc, origin } = e.detail;
    if (doc.id === state.noteId && state.view === 'notities') onOpenNoteChanged(doc, origin);
    renderAll();
  });
  repo.addEventListener('peers', renderAll);
  repo.addEventListener('vault', renderAll);
  sync.addEventListener('status', () => {
    updateBadge();
    if (state.view === 'apparaten') {
      const el = $('#relayStatus');
      if (el) el.textContent = relayStatusText();
      renderAll();
    }
  });
  sync.addEventListener('synced', (e) => {
    renderAll();
    if (pairDialogOpen()) return;
    const { stats, peer } = e.detail;
    toast(`Gesynchroniseerd met ${peer.name}${stats.received ? `: ${stats.received} ${stats.received === 1 ? 'wijziging' : 'wijzigingen'} ontvangen` : ''}.`);
  });
  sync.addEventListener('session-error', (e) => {
    if (!pairDialogOpen()) toast(e.detail.message);
  });
}

function wireStatic() {
  $('#newNote').onclick = newNote;
  $('#fab').onclick = newNote;
  $('#edBack').onclick = () => go('#/notities');
  $('#edMode').onclick = toggleReader;
  $('#edPin').onclick = togglePin;
  $('#edSpeak').onclick = toggleSpeak;
  $('#edHistory').onclick = showHistory;
  $('#edShare').onclick = shareOpenNote;
  $('#edDelete').onclick = trashOpenNote;
  $('#edMore').onclick = () => toggleMore();
  for (const b of $$('#formatBar [data-fmt]')) {
    // Focus in het tekstvak laten staan bij tikken, zodat de selectie bewaard blijft.
    b.addEventListener('pointerdown', (e) => e.preventDefault());
    b.addEventListener('click', () => applyFormat(b.dataset.fmt));
  }
  for (const f of ['#noteTitle', '#noteBody']) $(f).addEventListener('focus', (e) => { lastField = e.target; });
  $('#addItemForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#addItem');
    const text = input.value;
    input.value = '';
    await addItem(text);
    input.focus();
  });
  $('#clearChecked').onclick = clearChecked;

  const onInput = () => {
    setSaveState('saving');
    save();
    autosize();
    updateModeButton();
  };
  $('#noteTitle').addEventListener('input', onInput);
  $('#noteBody').addEventListener('input', onInput);
  $('#noteTitle').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $('#noteBody').focus();
    }
  });
  $('#noteBody').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    const ta = e.target;
    if (ta.selectionStart !== ta.selectionEnd) return;
    const r = continueList(ta.value, ta.selectionStart);
    if (!r) return;
    e.preventDefault();
    ta.value = r.value;
    ta.setSelectionRange(r.caret, r.caret);
    onInput();
  });
  $('#reader').addEventListener('change', async (e) => {
    const cb = e.target.closest('input[type="checkbox"][data-line]');
    if (!cb) return;
    const body = toggleCheckbox($('#noteBody').value, Number(cb.dataset.line), cb.checked);
    $('#noteBody').value = body;
    cb.closest('li').classList.toggle('done', cb.checked);
    $('#readerActions').hidden = !/^\s*[-*]\s+\[[xX]\]/m.test(body);
    await saveNow();
    announce(cb.checked ? 'Afgevinkt' : 'Niet meer afgevinkt');
  });

  $('#search').addEventListener('input', (e) => {
    state.query = e.target.value;
    renderList();
  });
  $('#search').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      $('.note-item')?.focus();
    }
    if (e.key === 'Escape' && e.target.value) {
      e.preventDefault();
      e.target.value = '';
      state.query = '';
      renderList();
    }
  });
  $('#tagFilter').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tag]');
    if (!b) return;
    state.tag = state.tag === b.dataset.tag ? null : b.dataset.tag;
    renderList();
    $(`#tagFilter [data-tag="${CSS.escape(b.dataset.tag)}"]`)?.focus();
    announce(state.tag ? `Filter: #${state.tag}. ${filteredNotes().length} notities.` : 'Filter uit');
  });
  $('#noteList').addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const items = $$('.note-item');
    const i = items.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    const next = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : items.length - 1;
    if (next < 0) $('#search').focus();
    else items[Math.min(next, items.length - 1)].focus();
  });

  // Klikken op knoppen met data-act (overal in de app)
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.closest('#dlg-pair, #dlg-conflict, #dlg-history')) return;
    const act = b.dataset.act;
    const id = b.dataset.id;
    switch (act) {
      case 'new': return newNote();
      case 'pair': return openPairDialog(ctx(), { mode: 'start' });
      case 'clear':
        state.query = '';
        state.tag = null;
        $('#search').value = '';
        renderList();
        return $('#search').focus();
      case 'compare': return showConflict(id);
      case 'restore-open':
        await repo.restoreNote(state.noteId);
        return announce('Teruggezet');
      case 'restore':
        await repo.restoreNote(id);
        toast('Notitie teruggezet.');
        return renderTrash();
      case 'purge': {
        const ok = await ask({ title: 'Definitief verwijderen?', text: 'De notitie wordt op al je apparaten definitief verwijderd. Dit kan niet ongedaan worden gemaakt.', ok: 'Definitief verwijderen', danger: true });
        if (ok) {
          await repo.purgeNote(id);
          renderTrash();
          announce('Definitief verwijderd');
        }
        return;
      }
      case 'empty-trash': {
        const notes = repo.notes({ deleted: true });
        const ok = await ask({ title: 'Prullenbak legen?', text: `${notes.length} ${notes.length === 1 ? 'notitie wordt' : 'notities worden'} op al je apparaten definitief verwijderd.`, ok: 'Prullenbak legen', danger: true });
        if (ok) {
          for (const n of notes) await repo.purgeNote(n.id);
          renderTrash();
          toast('Prullenbak geleegd.');
        }
        return;
      }
      case 'rename-device': {
        const d = repo.deviceById(id);
        const name = await ask({ title: 'Naam wijzigen', ok: 'Opslaan', input: { label: 'Naam van het apparaat', value: d?.name } });
        if (name?.trim()) {
          await repo.renameDevice(id, name.trim());
          renderDevices();
        }
        return;
      }
      case 'revoke': {
        const d = repo.deviceById(id);
        const ok = await ask({
          title: `“${d.name}” verwijderen?`,
          text: `Doe dit als het apparaat kwijt, gestolen of weggegeven is. Je andere apparaten weigeren het daarna, zodra ze dit horen. <br><br>Je notities blijven gewoon op je andere apparaten staan. Notities die al op “${esc(d.name)}” stonden, kun je daar niet op afstand wissen.`,
          ok: 'Apparaat verwijderen',
          danger: true,
        });
        if (ok) {
          for (const s of sync.sessions) if (s.peer?.id === id) s.close('Apparaat verwijderd');
          await repo.revokeDevice(id);
          toast(`${d.name} is verwijderd. Synchroniseer met je andere apparaten zodat zij het ook weten.`);
          renderDevices();
        }
        return;
      }
      case 'relay-save':
      case 'relay-test': {
        const url = $('#relayUrl').value.trim().replace(/\/+$/, '');
        const on = $('#relayOn').checked;
        if (act === 'relay-test' || on) {
          if (!url) {
            toast('Vul eerst het adres van het doorgeefluik in.');
            return $('#relayUrl').focus();
          }
          try {
            await pingRelay(url);
            if (act === 'relay-test') toast('Het doorgeefluik is bereikbaar.');
          } catch {
            toast('Het doorgeefluik is niet bereikbaar. Controleer het adres.');
            if (act === 'relay-test') return;
          }
        }
        if (act === 'relay-save') {
          saveSettings({ relayUrl: url, relayOn: on && !!url });
          sync.restartRelay();
          toast(on && url ? 'Automatisch synchroniseren staat aan.' : 'Opgeslagen.');
        }
        return;
      }
      case 'vault-rename': {
        const name = $('#vaultName').value.trim();
        if (name) {
          await repo.renameVault(name);
          toast('Naam opgeslagen.');
        }
        return;
      }
      case 'dev-rename': {
        const name = $('#devName').value.trim();
        if (name) {
          await repo.renameDevice(repo.device.id, name);
          toast('Naam opgeslagen.');
        }
        return;
      }
      case 'backup': return makeBackup();
      case 'export-md': {
        const md = repo.toMarkdown();
        if (window.Capacitor) {
          await copyText(md);
          return toast('Alle notities gekopieerd als tekst.');
        }
        download(`notities-${new Date().toISOString().slice(0, 10)}.md`, md, 'text/markdown');
        return toast('Notities geëxporteerd.');
      }
      case 'persist': {
        const ok = await navigator.storage?.persist?.();
        toast(ok ? 'Permanente opslag staat aan.' : 'De browser staat dit (nog) niet toe. Installeer de app via het browsermenu; dan lukt het meestal wel.');
        return updateStorageInfo();
      }
      case 'wipe': {
        const word = await ask({
          title: 'Dit apparaat wissen?',
          text: 'Alle notities, sleutels en instellingen op dit apparaat worden gewist. Typ <strong>WISSEN</strong> om te bevestigen.',
          ok: 'Wissen', danger: true, input: { label: 'Typ WISSEN', autocomplete: 'off' },
        });
        if (word?.trim().toUpperCase() !== 'WISSEN') return;
        sync.closeAll();
        sync.stopRelay();
        await repo.wipe();
        localStorage.clear();
        location.replace(location.pathname);
        return;
      }
      default:
    }
  });

  // Instellingen
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (!t.closest('#settingsContent')) {
      if (t.id === 'restoreFile' && t.files[0]) restoreBackup(t.files[0]).finally(() => { t.value = ''; });
      return;
    }
    if (t.id === 'restoreFile') {
      if (t.files[0]) restoreBackup(t.files[0]).finally(() => { t.value = ''; });
      return;
    }
    const map = {
      setWide: () => ({ spacing: t.checked ? 'wide' : 'normal' }),
      setReadable: () => ({ readable: t.checked }),
      setMotion: () => ({ motion: t.checked ? 'reduce' : 'system' }),
      setBig: () => ({ bigTargets: t.checked }),
      setStun: () => ({ stun: t.checked }),
    };
    if (t.name === 'theme') {
      saveSettings({ theme: t.value });
      announce('Kleuren aangepast');
    } else if (map[t.id]) {
      saveSettings(map[t.id]());
      announce('Instelling opgeslagen');
    }
  });
  document.addEventListener('input', (e) => {
    if (e.target.id === 'fontScale') {
      const v = Number(e.target.value);
      saveSettings({ fontScale: v });
      $('#fontOut').textContent = `${v}%`;
      e.target.setAttribute('aria-valuetext', `${v} procent`);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.target.id === 'restoreLabel' && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      $('#restoreFile').click();
    }
  });

  // Sneltoetsen
  document.addEventListener('keydown', (e) => {
    if ($$('dialog[open]').length) return;
    const typing = e.target.matches?.('input, textarea, select, [contenteditable]');
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveNow({ announceIt: true });
      return;
    }
    if (mod && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (state.view !== 'notities') go('#/notities');
      setTimeout(() => $('#search').focus(), 0);
      return;
    }
    if (e.altKey && !mod) {
      const k = e.code;
      if (k === 'KeyN') { e.preventDefault(); newNote(); return; }
      if (k === 'KeyP' && state.noteId) { e.preventDefault(); togglePin(); return; }
      if (k === 'KeyR' && state.noteId) { e.preventDefault(); toggleReader(); return; }
      if (k === 'KeyL' && state.noteId) { e.preventDefault(); toggleSpeak(); return; }
      const n = Number(k.replace('Digit', ''));
      if (n >= 1 && n <= 5) {
        e.preventDefault();
        go(`#/${Object.keys(VIEWS)[n - 1]}`);
        return;
      }
    }
    if (e.key === 'Escape' && state.noteId && state.view === 'notities') {
      e.preventDefault();
      go('#/notities');
      return;
    }
    if (typing || mod || e.altKey) return;
    if (e.key === '/') {
      e.preventDefault();
      if (state.view !== 'notities') go('#/notities');
      setTimeout(() => $('#search').focus(), 0);
    } else if (e.key === '?') {
      e.preventDefault();
      showShortcuts();
    }
  });

  window.addEventListener('beforeunload', () => {
    flushSave();
    repo.flush();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushSave();
      repo.flush();
    }
  });
  window.addEventListener('resize', autosize);
}

boot();
