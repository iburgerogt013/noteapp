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
