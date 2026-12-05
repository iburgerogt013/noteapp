// Kleine, veilige Markdown-weergave voor de leesmodus.
// Alles wordt eerst ge-escaped; alleen een vaste set opmaak wordt toegevoegd.

import { esc } from './dom.js';

function inline(text) {
  let s = esc(text);
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(c);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = s.replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  s = s.replace(/(^|[\s(])((?:https?:\/\/)[^\s<]+[^\s<.,;:!?)])/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  s = s.replace(/(^|\s)_([^_\s][^_]*)_/g, '$1<em>$2</em>');
  s = s.replace(/(^|[\s(])#([\p{L}\p{N}_-]{2,40})/gu, '$1<span class="tag-chip">#$2</span>');
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
  return s;
}

/**
 * @returns {string} HTML. Checkboxen hebben data-line met het regelnummer in de bron.
 */
export function renderMarkdown(src) {
  const lines = String(src || '').split('\n');
  const out = [];
  let list = null; // 'ul' | 'ol'
  let para = [];
  let inCode = false;
  let code = [];
  let cbCount = 0;

  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    para = [];
  };
  const closeList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  const openList = (type) => {
    if (list !== type) {
      closeList();
      out.push(`<${type}${type === 'ul' ? ' class="md-list"' : ''}>`);
      list = type;
    }
  };

  lines.forEach((line, i) => {
    if (/^```/.test(line)) {
      if (inCode) {
        out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
        code = [];
        inCode = false;
      } else {
        flushPara();
        closeList();
        inCode = true;
      }
      return;
    }
    if (inCode) {
      code.push(line);
      return;
    }
    let m;
    if (!line.trim()) {
      flushPara();
      closeList();
    } else if ((m = line.match(/^(#{1,3})\s+(.*)$/))) {
      flushPara();
      closeList();
      const lvl = m[1].length + 2; // h3..h5 binnen de notitie
      out.push(`<h${lvl}>${inline(m[2])}</h${lvl}>`);
    } else if (/^(-{3,}|\*{3,})\s*$/.test(line)) {
      flushPara();
      closeList();
      out.push('<hr>');
    } else if ((m = line.match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/))) {
      flushPara();
      openList('ul');
      const checked = m[1] !== ' ';
      const id = `cb-${i}-${cbCount++}`;
      out.push(`<li class="check${checked ? ' done' : ''}"><input type="checkbox" id="${id}" data-line="${i}" ${checked ? 'checked' : ''}><label for="${id}">${inline(m[2]) || '&nbsp;'}</label></li>`);
    } else if ((m = line.match(/^\s*[-*]\s+(.*)$/))) {
      flushPara();
      openList('ul');
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      flushPara();
      openList('ol');
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = line.match(/^>\s?(.*)$/))) {
      flushPara();
      closeList();
      out.push(`<blockquote>${inline(m[1])}</blockquote>`);
    } else {
      closeList();
      para.push(line);
    }
  });
  if (inCode) out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
  flushPara();
  closeList();
  return out.join('\n') || '<p class="muted">Deze notitie is nog leeg.</p>';
}

/** Zet een vinkje aan/uit in de brontekst. */
export function toggleCheckbox(src, lineNo, checked) {
  const lines = String(src).split('\n');
  lines[lineNo] = lines[lineNo].replace(/\[([ xX])\]/, checked ? '[x]' : '[ ]');
  return lines.join('\n');
}

/** Lijsten automatisch doortrekken bij Enter. Geeft null als er niets te doen is. */
export function continueList(value, caret) {
  const start = value.lastIndexOf('\n', caret - 1) + 1;
  const line = value.slice(start, caret);
  const m = line.match(/^(\s*)([-*]\s+\[[ xX]\]\s+|[-*]\s+|(\d+)([.)])\s+)(.*)$/);
  if (!m) return null;
  const [, indent, marker, num, sep, rest] = m;
  if (!rest.trim()) {
    // Lege lijstregel: lijst beëindigen.
    return { value: value.slice(0, start) + value.slice(caret), caret: start };
  }
  let next = marker;
  if (num) next = `${Number(num) + 1}${sep} `;
  else if (/\[[ xX]\]/.test(marker)) next = marker.replace(/\[[xX]\]/, '[ ]');
  const insert = `\n${indent}${next}`;
  return { value: value.slice(0, caret) + insert + value.slice(caret), caret: caret + insert.length };
}

// ---------- Opmaakknoppen (zonder dat je codes hoeft te typen) ----------

const PREFIX_RE = {
  check: /^(\s*)[-*]\s+\[[ xX]\]\s?/,
  bullet: /^(\s*)[-*]\s+(?!\[[ xX]\])/,
  number: /^(\s*)\d+[.)]\s+/,
  heading: /^#{1,3}\s+/,
};
const PREFIX = { check: '- [ ] ', bullet: '- ', heading: '# ' };

function stripPrefix(line) {
  for (const re of Object.values(PREFIX_RE)) {
    const m = line.match(re);
    if (m) return { indent: m[1] || '', rest: line.slice(m[0].length) };
  }
  const indent = line.match(/^\s*/)[0];
  return { indent, rest: line.slice(indent.length) };
}

/**
 * Zet de regel(s) van de selectie om naar een afvinklijstje, opsomming of kopje,
 * of haal die opmaak weer weg als alle regels hem al hebben.
 * @returns {{value: string, selStart: number, selEnd: number, removed: boolean}}
 */
export function toggleLinePrefix(value, selStart, selEnd, kind) {
  const start = value.lastIndexOf('\n', selStart - 1) + 1;
  let end = value.indexOf('\n', Math.max(selEnd - (selEnd > selStart && value[selEnd - 1] === '\n' ? 1 : 0), selStart));
  if (end < 0) end = value.length;
  const lines = value.slice(start, end).split('\n');
  const single = lines.length === 1;
  const relevant = lines.filter((l) => single || l.trim());
  const re = PREFIX_RE[kind];
  const removing = relevant.length > 0 && relevant.every((l) => re.test(l));
  const out = lines.map((l) => {
    if (!single && !l.trim()) return l;
    const { indent, rest } = stripPrefix(l);
    return removing ? indent + rest : indent + PREFIX[kind] + rest;
  });
  const block = out.join('\n');
  const newValue = value.slice(0, start) + block + value.slice(end);
  if (single) {
    // Cursor op dezelfde plek in de tekst houden (na het nieuwe voorvoegsel).
    const oldPrefixLen = lines[0].length - stripPrefix(lines[0]).rest.length;
    const newPrefixLen = out[0].length - stripPrefix(out[0]).rest.length;
    const shift = newPrefixLen - oldPrefixLen;
    const caret = Math.max(start + newPrefixLen, selStart + shift);
    const caretEnd = Math.max(caret, selEnd + shift);
    return { value: newValue, selStart: caret, selEnd: caretEnd, removed: removing };
  }
  return { value: newValue, selStart: start, selEnd: start + block.length, removed: removing };
}

export function hasChecklist(src) {
  return /^\s*[-*]\s+\[[ xX]\]/m.test(src || '');
}

/** Voeg een afvinkitem toe, direct onder het laatste afvinkitem (of onderaan). */
export function addChecklistItem(src, text) {
  const item = `- [ ] ${text.trim()}`;
  const lines = String(src || '').split('\n');
  let last = -1;
  lines.forEach((l, i) => { if (PREFIX_RE.check.test(l)) last = i; });
  if (last >= 0) {
    lines.splice(last + 1, 0, item);
    return lines.join('\n');
  }
  const body = String(src || '').replace(/\s+$/, '');
  return body ? `${body}\n\n${item}` : item;
}

/** Afgevinkte items verwijderen. Geeft {value, count}. */
export function removeCheckedItems(src) {
  const lines = String(src || '').split('\n');
  const keep = lines.filter((l) => !/^\s*[-*]\s+\[[xX]\]/.test(l));
  return { value: keep.join('\n'), count: lines.length - keep.length };
}
