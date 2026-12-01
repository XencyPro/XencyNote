import React, { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  AlignCenter, AlignLeft, AlignRight, ArrowDown, ArrowUp, Bold, Check, CheckSquare,
  ChevronDown, ChevronRight, Code2, Copy, Download, Droplet, Eye, EyeOff,
  FileText, Image as ImageIcon, Italic, Layout, Link as LinkIcon,
  List, ListOrdered, Maximize2, Pencil, Plus, Save, Scissors, Strikethrough,
  Table, Trash2, Type, Underline, Undo2, Upload, Wand2, X,
  Settings, Search, Layers,
} from 'lucide-react';
import { loadWorkspace, saveWorkspace } from './lib/storage';

const LEGACY_KEY = 'xonfox_vault_v11_neon';
const PREFERENCES_KEY = 'xencynote.preferences.v1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const makeId = () => crypto.randomUUID();
// Keep each section's own tools with that section so they remain available while scrolling.
const toolbarPortal = (_active, content) => content;
const DEFAULT_PREFERENCES = { theme: 'light', accent: 'violet', fontSize: 16, autosave: true, autosaveDelay: 700 };
const ACCENTS = {
  violet: { label: 'Violet', value: '#6d28d9', soft: '#f3e8ff' },
  blue:   { label: 'Blue',   value: '#2563eb', soft: '#dbeafe' },
  teal:   { label: 'Teal',   value: '#0f766e', soft: '#ccfbf1' },
  rose:   { label: 'Rose',   value: '#be123c', soft: '#ffe4e6' },
  amber:  { label: 'Amber',  value: '#b45309', soft: '#fef3c7' },
};

function normalizePreferences(value = {}) {
  const stored = value && typeof value === 'object' ? value : {};
  return {
    ...DEFAULT_PREFERENCES, ...stored,
    theme: ['light','dark','system'].includes(stored.theme) ? stored.theme : DEFAULT_PREFERENCES.theme,
    accent: ACCENTS[stored.accent] ? stored.accent : DEFAULT_PREFERENCES.accent,
    fontSize: Math.min(20, Math.max(14, Number(stored.fontSize) || DEFAULT_PREFERENCES.fontSize)),
    autosave: stored.autosave !== false,
    autosaveDelay: [300,700,1200].includes(Number(stored.autosaveDelay)) ? Number(stored.autosaveDelay) : DEFAULT_PREFERENCES.autosaveDelay,
  };
}
function readPreferences() {
  try { return normalizePreferences(JSON.parse(localStorage.getItem(PREFERENCES_KEY) || '{}')); }
  catch { return DEFAULT_PREFERENCES; }
}

function sanitizeHtml(html = '') {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  const allowed = new Set(['P','BR','H1','H2','H3','H4','H5','H6','STRONG','B','EM','I','U','S','STRIKE','UL','OL','LI','BLOCKQUOTE','PRE','CODE','A','DIV','SPAN','DETAILS','SUMMARY']);
  const discard = new Set(['SCRIPT','STYLE','IFRAME','OBJECT','EMBED','SVG','MATH','TEMPLATE','NOSCRIPT','NOEMBED','NOFRAMES','XMP','PLAINTEXT']);
  const htmlNamespace = 'http://www.w3.org/1999/xhtml';
  const safeHref = value => {
    try {
      const url = new URL(value);
      if (!['http:','https:','mailto:','tel:'].includes(url.protocol)) return '';
      if ((url.protocol==='http:'||url.protocol==='https:')&&!url.hostname) return '';
      if ((url.protocol==='mailto:'||url.protocol==='tel:')&&!url.pathname) return '';
      return url.href;
    } catch { return ''; }
  };
  const serialize = node => {
    if (node.nodeType === Node.TEXT_NODE) return escapeHtml(node.nodeValue || '');
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const tag = node.tagName;
    if (node.namespaceURI !== htmlNamespace || discard.has(tag)) return '';
    const children = [...node.childNodes].map(serialize).join('');
    if (!allowed.has(tag)) return children;

    const attrs = [];
    const addAttr = (name, value) => attrs.push(` ${name}="${escapeHtml(value)}"`);
    const align = node.style?.textAlign?.toLowerCase();
    if (['left','center','right','justify'].includes(align)) addAttr('style', `text-align:${align}`);
    if (tag === 'SPAN') {
      const classes = (node.getAttribute('class') || '').split(/\s+/).filter(name => /^hljs-[a-z0-9_-]+$/i.test(name));
      if (classes.length) addAttr('class', classes.join(' '));
    }
    if (tag === 'DETAILS') {
      if (node.getAttribute('class') === 'code-snippet') addAttr('class', 'code-snippet');
      if (node.hasAttribute('open')) addAttr('open', '');
    }
    if (tag === 'PRE') {
      const language = (node.getAttribute('data-language') || '').toLowerCase();
      if (/^(javascript|typescript|python|json|html|css|bash|plaintext)$/.test(language)) addAttr('data-language', language);
    }
    if (tag === 'A') {
      const href = safeHref(node.getAttribute('href') || '');
      if (href) {
        addAttr('href', href);
        addAttr('target', '_blank');
        addAttr('rel', 'noopener noreferrer nofollow');
      }
    }
    const open = `<${tag.toLowerCase()}${attrs.join('')}>`;
    return tag === 'BR' ? open : `${open}${children}</${tag.toLowerCase()}>`;
  };
  return [...doc.body.childNodes].map(serialize).join('');
}

const escapeHtml = text => String(text).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function normalizeLinkUrl(value) {
  let raw = String(value || '').trim();
  if (!raw || /\s/.test(raw)) return '';
  if (!/^[a-z][a-z0-9+.-]*:/i.test(raw) && /^(?:localhost|(?:[\w-]+\.)+[a-z]{2,})(?::\d+)?(?:[/?#][^\s]*)?$/i.test(raw)) raw = `https://${raw}`;
  try {
    const parsed = new URL(raw);
    if (['http:','https:'].includes(parsed.protocol) && parsed.hostname) return parsed.href;
    if (['mailto:','tel:'].includes(parsed.protocol) && parsed.pathname) return raw;
  } catch { /* invalid */ }
  return '';
}

function parseCodeSnippet(source) {
  let code = String(source || '').trim(), hint = '';
  const fence = code.match(/^```([a-z0-9_-]+)?\s*\n([\s\S]*?)\n?```$/i);
  if (fence) { hint = (fence[1] || '').toLowerCase(); code = fence[2]; }
  const aliases = {js:'javascript',ts:'typescript',py:'python',sh:'bash',shell:'bash',txt:'plaintext',text:'plaintext'};
  hint = aliases[hint] || hint;
  let language = ['javascript','typescript','python','json','html','css','bash','plaintext'].includes(hint) ? hint : '';
  if (!language && /^\s*<!doctype\s+html|<\/?[a-z][\w:-]*(?:\s[^<>]*)?>[\s\S]*<\/?[a-z][\w:-]*\s*>\s*$/i.test(code)) language = 'html';
  if (!language && /^(\s*\{|\s*\[)/.test(code)) { try { JSON.parse(code); language = 'json'; } catch { /* */ } }
  if (!language && /(^|\n)\s*(def\s+\w+|from\s+\S+\s+import\s+|import\s+\w+|print\s*\()/m.test(code)) language = 'python';
  if (!language && /(^|\n)\s*(?:[.#][\w-]+|[a-z][\w-]*)\s*\{[^}]*:[^}]*\}/i.test(code)) language = 'css';
  if (!language) language = 'javascript';
  return { code, language };
}

function highlightHtml(source) {
  const tagPattern = /<!--[\s\S]*?-->|<\/?[a-z][\w:-]*(?:\s[^<>]*?)?\s*\/?>/gi;
  let result = '', offset = 0, match;
  while ((match = tagPattern.exec(source))) {
    result += escapeHtml(source.slice(offset, match.index));
    const part = match[0];
    if (part.startsWith('<!--')) result += `<span class="hljs-comment">${escapeHtml(part)}</span>`;
    else {
      const parsed = part.match(/^<(\/)?([ a-z][\w:-]*)?([\s\S]*?)(\/?)\>$/i);
      if (!parsed) result += escapeHtml(part);
      else {
        const [,closing='',name,attrs='',selfClosing=''] = parsed;
        result += `<span class="hljs-punctuation">&lt;${closing}</span><span class="hljs-name">${escapeHtml(name||'')}</span>`;
        const ap = /([a-z_][\w:-]*)(\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/g; let ao = 0, am;
        while ((am = ap.exec(attrs))) { result += escapeHtml(attrs.slice(ao, am.index)); result += `<span class="hljs-attr">${escapeHtml(am[1])}</span>${escapeHtml(am[2])}<span class="hljs-string">${escapeHtml(am[3])}</span>`; ao = ap.lastIndex; }
        result += escapeHtml(attrs.slice(ao));
        result += `<span class="hljs-punctuation">${selfClosing?'/':''}&gt;</span>`;
      }
    }
    offset = tagPattern.lastIndex;
  }
  return result + escapeHtml(source.slice(offset));
}

function highlightCss(source) {
  const patterns=[
    ['comment',/\/\*[\s\S]*?\*\//y],
    ['string',/(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/y],
    ['property',/[a-z-]+(?=\s*:)/iy],
    ['selector',/(?:[.#][\w-]+|[a-z][\w-]*)(?=\s*[,{])/iy],
    ['number',/#[\da-f]{3,8}\b|\b\d+(?:\.\d+)?(?:px|em|rem|vh|vw|%)?\b/iy],
    ['keyword',/\b(?:important|inherit|initial|unset|auto|none|block|flex|grid|absolute|relative|fixed|sticky|transparent|currentcolor|red|white|black|blue|green)\b/iy],
  ];
  let html='',index=0;
  while(index<source.length){let found=false;for(const [token,pattern] of patterns){pattern.lastIndex=index;const match=pattern.exec(source);if(match&&match.index===index){html+=`<span class="hljs-${token}">${escapeHtml(match[0])}</span>`;index+=match[0].length;found=true;break;}}if(!found){html+=escapeHtml(source[index]);index++;}}
  return html;
}

function highlightCode(source, language = parseCodeSnippet(source).language) {
  if (language === 'html') return highlightHtml(source);
  if (language === 'css') return highlightCss(source);
  if (language === 'plaintext') return escapeHtml(source);
  const patterns = [
    ['comment',  /(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*)/y],
    ['string',   /(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)/y],
    ['number',   /\b(?:0x[\da-f]+|\d+(?:\.\d+)?)\b/iy],
    ['keyword',  /\b(?:const|let|var|function|return|if|else|for|while|class|new|import|from|export|default|async|await|try|catch|throw|typeof|instanceof|extends|this|true|false|null|undefined|def|print|in|not|and|or|pass|None|True|False|public|private|static|void|int|string|boolean|interface|type|switch|case|break|continue|yield|with|as)\b/y],
    ['function', /\b[A-Za-z_$][\w$]*(?=\s*\()/y],
    ['operator', /(?:===?|!==?|=>|\+\+|--|&&|\|\||\?\?|\+=|-=|\*=|\/=|[+*%=<>!?:.-])/y],
  ];
  let html = '', index = 0;
  while (index < source.length) {
    let found = false;
    for (const [token, pattern] of patterns) {
      pattern.lastIndex = index;
      const match = pattern.exec(source);
      if (match && match.index === index) { html += `<span class="hljs-${token}">${escapeHtml(match[0])}</span>`; index += match[0].length; found = true; break; }
    }
    if (!found) { html += escapeHtml(source[index]); index += 1; }
  }
  return html;
}

function codeBlockMarkup(source) {
  const { code, language } = parseCodeSnippet(source);
  const lines = code.split(/\r?\n/).length;
  return `<details class="code-snippet"${lines<=8?' open':''}><summary><span class="hljs-lang">${language.toUpperCase()} · ${lines} ${lines===1?'line':'lines'}</span><span class="hljs-copy" title="Copy code">Copy</span></summary><pre data-language="${language}"><code>${highlightCode(code, language)}</code></pre></details>`;
}

function captureEditorSelection(root) {
  const sel = window.getSelection();
  if (!sel?.rangeCount || !root.contains(sel.anchorNode)) return null;
  const range = sel.getRangeAt(0);
  const path = node => { const parts = []; while (node && node !== root) { const p = node.parentNode; if (!p) return null; parts.unshift([...p.childNodes].indexOf(node)); node = p; } return node === root ? parts : null; };
  return { startPath: path(range.startContainer), startOffset: range.startOffset, endPath: path(range.endContainer), endOffset: range.endOffset };
}
function restoreEditorSelection(root, bookmark) {
  if (!bookmark) return;
  const resolve = parts => parts?.reduce((n, i) => n?.childNodes?.[i] || null, root) || root;
  const start = resolve(bookmark.startPath), end = resolve(bookmark.endPath), range = document.createRange();
  try { range.setStart(start, Math.min(bookmark.startOffset, start.nodeType===Node.TEXT_NODE?start.length:start.childNodes.length)); range.setEnd(end, Math.min(bookmark.endOffset, end.nodeType===Node.TEXT_NODE?end.length:end.childNodes.length)); const sel = window.getSelection(); sel?.removeAllRanges(); sel?.addRange(range); } catch { /* position gone */ }
}

function makeBlock(type) {
  const id = makeId();
  const data = {
    text:      { content: '' },
    code:      { layout: 'stack', snippets: [{ id: makeId(), label: 'index.html', language: 'html', code: '', collapsed: false }] },
    checklist: { items: [{ id: makeId(), text: '', completed: false, priority: 'normal', dueDate: '', notes: '' }] },
    table:     { rows: [['COL 1','COL 2'],['','']] },
    color:     { swatches: [{ id: makeId(), hex: '#FF3F7F', label: 'Primary', usage: 'Brand' }] },
    font:      { fonts: [{ id: makeId(), family: 'Inter', usage: 'Headings', weight: 'Bold' }] },
    link:      { links: [{ id: makeId(), url: 'https://', platform: 'Website' }] },
    logo:      { images: [] },
  }[type] || {};
  const title = type==='text' ? 'NOTE' : type==='logo' ? 'IMAGE RESOURCES' : `${type.toUpperCase()} SECTION`;
  return { id, type, title, collapsed: false, ...data };
}
function normalizeBlock(block) {
  if (!block || typeof block !== 'object') return null;
  const type = ['text','code','checklist','table','color','font','link','logo'].includes(block.type) ? block.type : 'text';
  const data = block.data && typeof block.data === 'object' ? block.data : block;
  const title = type==='logo'&&block.title==='LOGO SECTION' ? 'IMAGE RESOURCES' : String(block.title||`${type.toUpperCase()} SECTION`);
  return { ...makeBlock(type), ...data, id: UUID_RE.test(block.id) ? block.id : makeId(), type, title: title.slice(0,120), layout: type==='logo' ? 'stack' : data.layout, collapsed: Boolean(block.collapsed) };
}

function normalizeImportedBlock(block) {
  const normalized = normalizeBlock(block);
  if (!normalized || normalized.type !== 'logo') return normalized;
  // Backups are untrusted input: only accept locally embedded image data, never
  // remote URLs that could trigger network requests just by opening the workspace.
  const safeDataUrl = /^data:image\/(?:png|jpeg|webp|gif|avif|svg\+xml);base64,[a-z\d+/=]+$/i;
  normalized.images = (normalized.images || []).filter(image =>
    image && typeof image.url === 'string' && image.url.length <= 7 * 1024 * 1024 && safeDataUrl.test(image.url)
  );
  return normalized;
}

function preferencesForExport(value) {
  const { googleFontsApiKey: _privateKey, ...safePreferences } = value || {};
  return safePreferences;
}

function textLength(html = '') {
  const div = document.createElement('div'); div.innerHTML = sanitizeHtml(html); return (div.textContent || '').length;
}
function blockSearchText(block) {
  return JSON.stringify(block, (_k, v) => typeof v==='string'&&v.startsWith('data:') ? '' : v).toLowerCase();
}
function shadeColor(hex, amount) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return '#888888';
  const ch = [1,3,5].map(i => parseInt(hex.slice(i,i+2),16));
  return `#${ch.map(c => Math.round(c+(amount>0?255-c:c)*amount).toString(16).padStart(2,'0')).join('')}`.toUpperCase();
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

// ─── Export Helpers ───────────────────────────────────────────────────────────
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function safeFilename(name) { return (name || 'xencynote').replace(/[^a-z0-9-_]/gi, '_'); }

function blockToPlainText(block) {
  const lines = [`\n=== ${block.title} ===\n`];
  if (block.type === 'text' || block.type === 'code') {
    if (block.type === 'text') {
      const div = document.createElement('div'); div.innerHTML = sanitizeHtml(block.content || '');
      lines.push(div.textContent || '');
    } else {
      (block.snippets || []).forEach(s => { lines.push(`--- ${s.label} [${s.language}] ---\n${s.code || ''}`); });
    }
  } else if (block.type === 'checklist') {
    (block.items || []).forEach(item => { lines.push(`${item.completed ? '[x]' : '[ ]'} ${item.text}${item.dueDate?' (due '+item.dueDate+')':''}`); });
  } else if (block.type === 'color') {
    (block.swatches || []).forEach(s => { lines.push(`${s.label} — ${s.hex} (${s.usage})`); });
  } else if (block.type === 'font') {
    (block.fonts || []).forEach(f => { lines.push(`${f.family} · ${f.usage} · ${f.weight}`); });
  } else if (block.type === 'link') {
    (block.links || []).forEach(l => { lines.push(`${l.platform}: ${l.url}`); });
  } else if (block.type === 'table') {
    (block.rows || []).forEach(row => { lines.push(row.join('\t')); });
  }
  return lines.join('\n');
}

// ─── Toolbar ─────────────────────────────────────────────────────────────────
const toolBtn = 'toolbar-button h-8 min-w-8 rounded-md border px-1.5 inline-flex items-center justify-center active:scale-95';

function RichToolbar({ editorRef, rangeRef, undo, redo, canUndo, canRedo }) {
  const [codeHint, setCodeHint] = useState('');
  const hint = msg => { setCodeHint(msg); window.setTimeout(() => setCodeHint(''), 2400); };
  const run = (cmd, value = null) => {
    const editor = editorRef.current; if (!editor) return;
    editor.focus();
    const sel = window.getSelection();
    if (rangeRef.current && editor.contains(rangeRef.current.commonAncestorContainer)) {
      try { sel?.removeAllRanges(); sel?.addRange(rangeRef.current); } catch { /* */ }
    }
    const cur = sel?.anchorNode?.nodeType===Node.ELEMENT_NODE ? sel.anchorNode : sel?.anchorNode?.parentElement;
    if (cur?.closest('details.code-snippet,code')) { hint('Formatting inside code is disabled.'); return; }
    if (cmd==='formatBlock' && String(value).toLowerCase()==='blockquote') {
      const q = cur?.closest('blockquote');
      if (q) { const p = q.parentNode; while (q.firstChild) p.insertBefore(q.firstChild,q); q.remove(); editor.dispatchEvent(new Event('input',{bubbles:true})); return; }
    }
    document.execCommand(cmd, false, value);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const link = () => {
    const url = prompt('Paste a full link (https://, mailto:, or tel:)');
    const safeUrl = normalizeLinkUrl(url); if (!safeUrl) return;
    const editor = editorRef.current; if (!editor) return;
    editor.focus(); const sel = window.getSelection();
    if (rangeRef.current && editor.contains(rangeRef.current.commonAncestorContainer)) { sel?.removeAllRanges(); sel?.addRange(rangeRef.current); }
    const anchor = sel?.anchorNode?.nodeType===Node.ELEMENT_NODE ? sel.anchorNode : sel?.anchorNode?.parentElement;
    if (anchor?.closest('details.code-snippet,code')) { hint('Links cannot be nested inside code.'); return; }
    if (sel?.isCollapsed) document.execCommand('insertHTML', false, `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url?.trim()||safeUrl)}</a>`);
    else document.execCommand('createLink', false, safeUrl);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const insertSnippet = source => {
    const editor = editorRef.current; if (!editor) return;
    editor.focus(); const sel = window.getSelection();
    if (rangeRef.current && editor.contains(rangeRef.current.commonAncestorContainer)) { sel?.removeAllRanges(); sel?.addRange(rangeRef.current); }
    const sn = sel?.anchorNode?.nodeType===Node.ELEMENT_NODE ? sel.anchorNode : sel?.anchorNode?.parentElement;
    if (sn?.closest('details.code-snippet,code')) { hint('This text is already inside code.'); return; }
    document.execCommand('insertHTML', false, codeBlockMarkup(source));
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const code = () => {
    const editor = editorRef.current; if (!editor) return; editor.focus();
    const sel = window.getSelection();
    if (rangeRef.current && editor.contains(rangeRef.current.commonAncestorContainer)) { sel?.removeAllRanges(); sel?.addRange(rangeRef.current); }
    const selected = sel?.toString() || '';
    if (selected.trim()) { insertSnippet(selected); return; }
    hint('Select a code snippet in your note first.');
  };
  const TOOLS = [
    [Bold,'bold','Bold','B'],[Italic,'italic','Italic','I'],[Underline,'underline','Underline','U'],
    [Strikethrough,'strikeThrough','Strike'],
    [List,'insertUnorderedList','Bullets'],[ListOrdered,'insertOrderedList','Numbered'],
    [FileText,'formatBlock','Quote'],[Code2,'code','Code snippet'],
    [LinkIcon,'link','Link'],
    [AlignLeft,'justifyLeft','Left'],[AlignCenter,'justifyCenter','Center'],[AlignRight,'justifyRight','Right'],
    [Scissors,'removeFormat','Clear'],
  ];
  return <div className="editor-toolbar sticky top-[54px] z-30 flex flex-wrap gap-0.5 rounded-md border p-1 backdrop-blur">
    <select aria-label="Text style" defaultValue="p" onMouseDown={e=>{const s=window.getSelection();if(s?.rangeCount)rangeRef.current=s.getRangeAt(0).cloneRange();}} onChange={e=>run('formatBlock',e.target.value==='p'?'p':`h${e.target.value}`)} className="toolbar-select h-8 rounded-md border px-2 text-xs font-bold mr-1">
      <option value="p">Text</option>{[1,2,3,4,5,6].map(n=><option key={n} value={n}>H{n}</option>)}
    </select>
    {TOOLS.map(([Icon,cmd,title]) => <button key={title} type="button" aria-label={title} className={toolBtn} onMouseDown={e=>e.preventDefault()} onClick={()=>cmd==='link'?link():cmd==='code'?code():run(cmd,title==='Quote'?'blockquote':null)} title={title}><Icon size={14}/></button>)}
    <span className="toolbar-divider mx-0.5 h-5 w-px self-center"/>
    <button type="button" aria-label="Undo" disabled={!canUndo} className={toolBtn} onMouseDown={e=>e.preventDefault()} onClick={undo} title="Undo · Ctrl+Z"><Undo2 size={14}/></button>
    <button type="button" aria-label="Redo" disabled={!canRedo} className={toolBtn} onMouseDown={e=>e.preventDefault()} onClick={redo} title="Redo · Ctrl+Shift+Z"><Undo2 className="scale-x-[-1]" size={14}/></button>
    {codeHint && <span className="toolbar-hint self-center ml-1" role="status">{codeHint}</span>}
  </div>;
}

// ─── Rich Editor ─────────────────────────────────────────────────────────────
function RichEditor({ value, onChange, placeholder, minHeight = 110, fontSize = 16, active = false, onActivate }) {
  const ref = useRef(null), rangeRef = useRef(null), bookmarkRef = useRef(null);
  const historyRef = useRef({ current: null, past: [], future: [], bookmark: null, lastGroup: null });
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const updHist = () => { setCanUndo(historyRef.current.past.length > 0); setCanRedo(historyRef.current.future.length > 0); };
  const rememberSel = useCallback(() => {
    const sel = window.getSelection();
    if (sel?.rangeCount && ref.current?.contains(sel.anchorNode)) { rangeRef.current = sel.getRangeAt(0).cloneRange(); bookmarkRef.current = captureEditorSelection(ref.current); historyRef.current.bookmark = bookmarkRef.current; }
  }, []);
  useEffect(() => {
    if (!ref.current) return;
    const safe = sanitizeHtml(value || '');
    if (ref.current.innerHTML !== safe) { ref.current.innerHTML = safe; historyRef.current = { current: safe, past: [], future: [], bookmark: null, lastGroup: null }; bookmarkRef.current = null; updHist(); }
    else if (historyRef.current.current === null) historyRef.current.current = safe;
  }, [value]);
  useEffect(() => { document.addEventListener('selectionchange', rememberSel); return () => document.removeEventListener('selectionchange', rememberSel); }, [rememberSel]);
  const restoreHistory = dir => {
    const editor = ref.current, h = historyRef.current; if (!editor) return;
    const from = dir==='undo' ? h.past : h.future, to = dir==='undo' ? h.future : h.past;
    if (!from.length) return;
    to.push({ html: h.current, bookmark: captureEditorSelection(editor) });
    const snap = from.pop(); h.current = snap.html; h.bookmark = snap.bookmark; h.lastGroup = null;
    editor.innerHTML = snap.html; onChange(snap.html); editor.focus(); restoreEditorSelection(editor, snap.bookmark); bookmarkRef.current = snap.bookmark;
    const sel = window.getSelection(); if (sel?.rangeCount) rangeRef.current = sel.getRangeAt(0).cloneRange();
    updHist();
  };
  const handleEditorClick = async event => {
    const cp = event.target instanceof Element ? event.target.closest('.hljs-copy') : null;
    if (!cp) return; event.preventDefault(); event.stopPropagation();
    const code = cp.closest('details.code-snippet')?.querySelector('pre code')?.textContent || '';
    if (!code) return;
    setCopyStatus(await copyText(code) ? 'Code copied to clipboard.' : 'Could not copy code.');
    window.setTimeout(() => setCopyStatus(''), 1800);
  };
  const handleInput = event => {
    const editor = ref.current; if (!editor) return;
    const next = sanitizeHtml(editor.innerHTML || ''), h = historyRef.current, now = Date.now();
    const inputType = event.nativeEvent?.inputType || event.inputType || '';
    if (editor.innerHTML !== next) { const bm = captureEditorSelection(editor); editor.innerHTML = next; restoreEditorSelection(editor, bm); }
    if (next !== h.current) {
      const isTyping = /^(insertText|deleteContentBackward|deleteContentForward)$/.test(inputType);
      const grouped = isTyping && h.lastGroup?.type===inputType && now-h.lastGroup.time<900;
      if (h.current !== null && !grouped) { h.past.push({ html: h.current, bookmark: bookmarkRef.current || h.bookmark }); if (h.past.length > 120) h.past.shift(); }
      h.future = []; h.current = next; h.lastGroup = isTyping ? { type: inputType, time: now } : null;
      updHist();
    }
    h.bookmark = captureEditorSelection(editor); bookmarkRef.current = h.bookmark;
    onChange(next);
  };
  const insertRichTextHtml = html => {
    const editor = ref.current;
    if (!editor) return;
    document.execCommand('insertHTML', false, sanitizeHtml(html));
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const handlePaste = event => {
    const html = event.clipboardData?.getData('text/html');
    if (!html) return;
    event.preventDefault();
    insertRichTextHtml(html);
  };
  const handleDrop = event => {
    const html = event.dataTransfer?.getData('text/html');
    if (!html) return;
    event.preventDefault();
    const editor = ref.current;
    if (!editor) return;
    let range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
    if (!range) {
      const position = document.caretPositionFromPoint?.(event.clientX, event.clientY);
      if (position) {
        range = document.createRange();
        range.setStart(position.offsetNode, position.offset);
        range.collapse(true);
      }
    }
    if (range && editor.contains(range.startContainer)) {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    } else {
      const selection = window.getSelection();
      if (!selection?.rangeCount || !editor.contains(selection.getRangeAt(0).commonAncestorContainer)) return;
    }
    insertRichTextHtml(html);
  };
  const handleKeyDown = event => {
    if (event.ctrlKey || event.metaKey) { const k = event.key.toLowerCase(); if (k==='z') { event.preventDefault(); event.shiftKey ? restoreHistory('redo') : restoreHistory('undo'); return; } if (k==='y') { event.preventDefault(); restoreHistory('redo'); return; } }
    bookmarkRef.current = captureEditorSelection(ref.current); historyRef.current.bookmark = bookmarkRef.current;
    if (event.key === 'Enter' && !event.shiftKey) {
      const sel = window.getSelection();
      if (sel?.isCollapsed && sel.anchorNode) {
        const anchor = sel.anchorNode.nodeType===Node.ELEMENT_NODE ? sel.anchorNode : sel.anchorNode.parentElement;
        const quote = anchor?.closest('blockquote');
        if (quote) {
          const ab = anchor?.closest('p,div,blockquote');
          if (ab && !ab.textContent.trim()) {
            event.preventDefault();
            const p = document.createElement('p'); p.innerHTML = '<br>';
            if (ab===quote || !quote.textContent.trim()) quote.replaceWith(p); else { ab.remove(); quote.after(p); }
            const r = document.createRange(); r.selectNodeContents(p); r.collapse(true); sel.removeAllRanges(); sel.addRange(r);
            ref.current?.dispatchEvent(new Event('input',{bubbles:true})); rememberSel(); return;
          }
        }
      }
    }
  };
  const sanitizedValue = sanitizeHtml(value || '');
  const parsedValue = new DOMParser().parseFromString(sanitizedValue, 'text/html');
  const isEmpty = !(parsedValue.body.textContent || '').trim();
  return <div className="rich-editor-group space-y-1">
    {toolbarPortal(active, <RichToolbar editorRef={ref} rangeRef={rangeRef} undo={() => restoreHistory('undo')} redo={() => restoreHistory('redo')} canUndo={canUndo} canRedo={canRedo}/>)}
    <span className="sr-only" role="status" aria-live="polite">{copyStatus}</span>
    <div ref={ref} contentEditable suppressContentEditableWarning onFocus={onActivate} onInput={handleInput} onPaste={handlePaste} onDrop={handleDrop} onKeyDown={handleKeyDown} onKeyUp={rememberSel} onMouseUp={rememberSel} onClick={handleEditorClick} data-empty={isEmpty} data-placeholder={placeholder} className="rich-editor rounded-lg border px-4 py-3 leading-7 outline-none focus:ring-2" style={{ minHeight, fontSize }}/>
  </div>;
}

// ─── Section Shell ────────────────────────────────────────────────────────────
function Section({ block, onUpdate, onDelete, onDuplicate, onMoveUp, onMoveDown, canMoveUp, canMoveDown, viewMode, onActivate, children }) {
  const Icon = SECTION_MENU.find(([t]) => t === block.type)?.[2] || FileText;
  const isCollapsed = Boolean(block.collapsed);
  return <section data-section-id={block.id} onFocusCapture={onActivate} className={`section-card border ${viewMode ? 'is-view' : ''}`}>
    <div className={`section-card-heading flex items-center gap-2 ${!isCollapsed ? 'mb-3 border-b pb-2.5' : ''}`}>
      {!viewMode && <button type="button" onClick={() => onUpdate({ collapsed: !isCollapsed })} className="section-collapse-button" aria-label={isCollapsed ? 'Expand' : 'Collapse'} title={isCollapsed ? 'Expand section' : 'Collapse section'}>
        {isCollapsed ? <ChevronRight size={14}/> : <ChevronDown size={14}/>}
      </button>}
      <span className="accent-soft rounded-md p-1.5"><Icon size={14}/></span>
      {viewMode
        ? <span className="section-title text-xs font-black tracking-[0.18em]">{block.title}</span>
        : <input aria-label="Section title" value={block.title} onChange={e => onUpdate({ title: e.target.value })} className="section-title min-w-0 flex-1 bg-transparent text-xs font-black tracking-[0.18em] outline-none"/>
      }
      {!viewMode && <div className="section-actions ml-auto flex items-center gap-1">
        <button type="button" onClick={onMoveUp}   disabled={!canMoveUp}   className="section-action-button is-icon" title="Move up"   aria-label="Move up"><ArrowUp size={13}/></button>
        <button type="button" onClick={onMoveDown} disabled={!canMoveDown} className="section-action-button is-icon" title="Move down" aria-label="Move down"><ArrowDown size={13}/></button>
        <button type="button" onClick={onDuplicate} className="section-action-button is-icon" title="Duplicate" aria-label="Duplicate section"><Copy size={13}/></button>
        <button type="button" onClick={onDelete}    className="section-action-button is-danger is-icon" title="Delete" aria-label="Delete section"><Trash2 size={13}/></button>
      </div>}
    </div>
    {(!isCollapsed || viewMode) && children}
  </section>;
}

// ─── Code Section ─────────────────────────────────────────────────────────────
const CODE_LANGUAGES = [['html','HTML'],['css','CSS'],['javascript','JavaScript'],['typescript','TypeScript'],['python','Python'],['json','JSON'],['bash','Bash'],['plaintext','Plain text']];

function formatPastedCode(source, language) {
  const code=String(source||'').replace(/\r\n?/g,'\n').trim();
  if (!code) return code;
  if (language==='json') { try { return JSON.stringify(JSON.parse(code),null,2); } catch { return code; } }
  if (language==='html') {
    const tokens=code.match(/<!--[\s\S]*?-->|<![^>]*>|<\?[\s\S]*?\?>|<\/?[A-Za-z][^>]*>|[^<]+/g)||[code];
    const voidTags=new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
    let depth=0; const lines=[];
    for (const raw of tokens) { const token=raw.trim(); if (!token) continue;
      if (/^<\//.test(token)) depth=Math.max(0,depth-1);
      lines.push(`${'  '.repeat(depth)}${token}`);
      const open=token.match(/^<([a-z][\w:-]*)\b[^>]*>$/i);
      if (open&&!/^<\//.test(token)&&!/\/\s*>$/.test(token)&&!voidTags.has(open[1].toLowerCase())) depth++;
    }
    return lines.join('\n');
  }
  if (language==='css') {
    const tokens=code.match(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[{};]|[^{};]+/g)||[code];
    let depth=0,pending='';const lines=[];
    const flush=suffix=>{const value=pending.trim();if(value)lines.push(`${'  '.repeat(depth)}${value}${suffix}`);pending='';};
    for(const token of tokens){if(token==='{'){flush(' {');depth++;}else if(token===';'){flush(';');}else if(token==='}'){flush('');depth=Math.max(0,depth-1);lines.push(`${'  '.repeat(depth)}}`);}else pending+=token;}
    flush('');return lines.join('\n');
  }
  if (language==='javascript'||language==='typescript') {
    let depth=0,parens=0,line='',index=0;const lines=[];
    const flush=()=>{const value=line.trim();if(value)lines.push(`${'  '.repeat(depth)}${value}`);line='';};
    while(index<code.length){
      const char=code[index],next=code[index+1];
      if(char==='"'||char==="'"||char==='`'){const quote=char;line+=char;index++;while(index<code.length){const part=code[index++];line+=part;if(part==='\\'&&index<code.length)line+=code[index++];else if(part===quote)break;}continue;}
      if(char==='/'&&next==='/'){while(index<code.length&&code[index]!=='\n')line+=code[index++];flush();index++;continue;}
      if(char==='/'&&next==='*'){line+='/*';index+=2;while(index<code.length){const part=code[index++];line+=part;if(part==='*'&&code[index]==='/'){line+='/';index++;break;}}continue;}
      if(char==='(')parens++;if(char===')')parens=Math.max(0,parens-1);
      if(char==='{'){line=line.trimEnd();line+=line?' {':'{';flush();depth++;index++;continue;}
      if(char==='}'){flush();depth=Math.max(0,depth-1);lines.push(`${'  '.repeat(depth)}}`);index++;continue;}
      if(char===';'&&parens===0){line+=';';flush();index++;continue;}
      if((char===';'||char===',')&&!line.trim()&&lines.length&&lines[lines.length-1].endsWith('}')){lines[lines.length-1]+=char;index++;continue;}
      if(char==='\n'){flush();index++;continue;}
      if(/\s/.test(char)){if(line&&!line.endsWith(' '))line+=' ';index++;continue;}
      line+=char;index++;
    }
    flush();return lines.join('\n');
  }
  return code;
}

function CodeBlock({ block, onUpdate, viewMode, active = false }) {
  const snippets = block.snippets?.length ? block.snippets : [{ id: makeId(), label: 'index.html', language: 'html', code: '', collapsed: false }];
  const [copiedId, setCopiedId] = useState('');
  const layout = block.layout === 'split' && snippets.length > 1 ? 'split' : 'stack';

  const patchSnippet = (id, patch) => onUpdate({ snippets: snippets.map(s => s.id===id ? {...s,...patch} : s) });
  const addSnippet = () => {
    const nextLang = !snippets.some(s=>s.language==='css') && snippets.some(s=>s.language==='html') ? ['css','styles.css']
      : !snippets.some(s=>s.language==='javascript') && snippets.some(s=>s.language==='css') ? ['javascript','script.js']
      : ['javascript', `snippet-${snippets.length+1}.js`];
    onUpdate({ snippets: [...snippets, { id: makeId(), label: nextLang[1], language: nextLang[0], code: '', collapsed: false }] });
  };
  const removeSnippet = id => { if (snippets.length <= 1) return; onUpdate({ snippets: snippets.filter(s => s.id !== id) }); };
  const copySnippet  = async s => { const ok = await copyText(s.code||''); setCopiedId(ok?s.id:'err'); setTimeout(()=>setCopiedId(''),1500); };
  const allCollapsed = snippets.every(s => s.collapsed);

  return <div className="code-library">
    {!viewMode && toolbarPortal(active, <div className="editor-toolbar topbar-editor-tools" aria-label="Code section tools">
      {snippets.length > 1 && <button type="button" className="toolbar-button" onClick={() => onUpdate({ layout: layout==='split'?'stack':'split' })} title={layout==='split'?'Stack layout':'Split layout'} aria-label={layout==='split'?'Stack layout':'Split layout'}><Layout size={15}/></button>}
      {snippets.length > 1 && <button type="button" className="toolbar-button" onClick={() => onUpdate({ snippets: snippets.map(s=>({...s,collapsed:!allCollapsed})) })} title={allCollapsed?'Expand all':'Collapse all'} aria-label={allCollapsed?'Expand all':'Collapse all'}>{allCollapsed?<Eye size={15}/>:<EyeOff size={15}/>}</button>}
      <button type="button" className="toolbar-button" onClick={addSnippet} title="Add code snippet" aria-label="Add code snippet"><Plus size={15}/></button>
    </div>)}
    <div className={`code-snippets-grid ${layout==='split'?'is-split':''}`}>
      {snippets.map((snippet, idx) => {
        const isCollapsed = Boolean(snippet.collapsed);
        const lines = (snippet.code||'').split(/\r?\n/).length;
        return <article key={snippet.id} className="code-pane">
          <div className="code-pane-header">
            <button type="button" className="code-pane-toggle" onClick={() => patchSnippet(snippet.id, { collapsed: !isCollapsed })} aria-expanded={!isCollapsed} title={isCollapsed?'Expand':'Collapse'}>
              {isCollapsed ? <ChevronRight size={13}/> : <ChevronDown size={13}/>}
            </button>
            {viewMode
              ? <span className="code-pane-label">{snippet.label || `file-${idx+1}`}</span>
              : <input aria-label={`File ${idx+1} name`} value={snippet.label||''} onChange={e=>patchSnippet(snippet.id,{label:e.target.value})} className="code-pane-label" placeholder={`file-${idx+1}`}/>
            }
            {!viewMode && <select aria-label="Language" value={snippet.language||'javascript'} onChange={e=>patchSnippet(snippet.id,{language:e.target.value})} className="code-pane-lang">
              {CODE_LANGUAGES.map(([v,n])=><option key={v} value={v}>{n}</option>)}
            </select>}
            {viewMode && <span className="code-pane-lang-badge">{snippet.language?.toUpperCase()}</span>}
            <span className="code-pane-lines">{lines}L</span>
            <div className="code-pane-actions">
              <button type="button" className="code-pane-btn" onClick={() => copySnippet(snippet)} title="Copy code">
                {copiedId===snippet.id ? <Check size={12}/> : <Copy size={12}/>}
              </button>
              {!viewMode && snippets.length > 1 && <button type="button" className="code-pane-btn is-danger" onClick={() => removeSnippet(snippet.id)} title="Remove"><X size={12}/></button>}
            </div>
          </div>
          {!isCollapsed && (viewMode
            ? <pre className="code-pane-preview"><code dangerouslySetInnerHTML={{ __html: highlightCode(snippet.code||'', snippet.language||'javascript') }}/></pre>
            : <div className="code-editor-wrap">
              <pre aria-hidden="true" className="code-editor-highlight"><code dangerouslySetInnerHTML={{__html:`${highlightCode(snippet.code||'',snippet.language||'javascript')}\n`}}/></pre>
              <textarea
                aria-label={`${snippet.label||'Code'} editor`}
                value={snippet.code||''}
                onChange={e => patchSnippet(snippet.id, { code: e.target.value })}
                onPaste={e=>{e.preventDefault();const target=e.currentTarget;const value=target.value;const start=target.selectionStart;const end=target.selectionEnd;const pasted=formatPastedCode(e.clipboardData.getData('text/plain'),snippet.language||'javascript');const next=value.slice(0,start)+pasted+value.slice(end);patchSnippet(snippet.id,{code:next});requestAnimationFrame(()=>{target.selectionStart=target.selectionEnd=start+pasted.length;});}}
                onScroll={e=>{const overlay=e.currentTarget.previousElementSibling;if(overlay){overlay.scrollTop=e.currentTarget.scrollTop;overlay.scrollLeft=e.currentTarget.scrollLeft;}}}
                onKeyDown={e => { if (e.key==='Tab') { e.preventDefault(); const { selectionStart:ss,selectionEnd:se,value:v } = e.target; patchSnippet(snippet.id,{code:`${v.slice(0,ss)}  ${v.slice(se)}`}); requestAnimationFrame(()=>{e.target.selectionStart=e.target.selectionEnd=ss+2;}); } }}
                className="code-pane-editor"
                placeholder={`Write or paste ${snippet.language||'code'} here…`}
                spellCheck={false}
              />
              </div>
          )}
        </article>;
      })}
    </div>
  </div>;
}

// ─── Task List ────────────────────────────────────────────────────────────────
function TaskList({ block, onUpdate, viewMode, active = false }) {
  const items = block.items || [], done = items.filter(i => i.completed).length;
  const patch = (id, p) => onUpdate({ items: items.map(i => i.id===id ? {...i,...p} : i) });
  return <div className="task-list">
    <div className="task-progress-row">
      <span>{done} of {items.length} done</span>
      <div className="task-progress"><span style={{ width: `${items.length ? done/items.length*100 : 0}%` }}/></div>
    </div>
    <div className="task-items">
      {items.map((item, idx) => <article key={item.id} className={`task-card ${item.completed?'is-complete':''}`}>
        <button type="button" aria-label={item.completed?'Mark incomplete':'Mark complete'} onClick={() => !viewMode && patch(item.id,{completed:!item.completed})} className={`task-check ${item.completed?'checked':''}`}>
          {item.completed && <Check size={13}/>}
        </button>
        <div className="task-fields">
          {viewMode
            ? <span className={`task-title-input ${item.completed?'line-through':''}`}>{item.text || <em>Untitled task</em>}</span>
            : <input aria-label={`Task ${idx+1}`} value={item.text||''} onChange={e=>patch(item.id,{text:e.target.value})} className={`task-title-input ${item.completed?'line-through':''}`} placeholder="What needs to get done?"/>
          }
          <div className="task-meta">
            {!viewMode && <>
              <label><span>Priority</span><select aria-label="Priority" value={item.priority||'normal'} onChange={e=>patch(item.id,{priority:e.target.value})} className={`priority-select priority-${item.priority||'normal'}`}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select></label>
              <label><span>Due</span><input aria-label="Due date" type="date" value={item.dueDate||''} onChange={e=>patch(item.id,{dueDate:e.target.value})}/></label>
            </>}
            {viewMode && item.dueDate && <span className="task-due-badge">Due {item.dueDate}</span>}
            {viewMode && <span className={`task-priority-badge priority-${item.priority||'normal'}`}>{item.priority||'normal'}</span>}
            {!viewMode && <details className="task-notes"><summary>Notes</summary><textarea aria-label="Task notes" rows="2" value={item.notes||''} onChange={e=>patch(item.id,{notes:e.target.value})} placeholder="Add context…"/></details>}
            {viewMode && item.notes && <span className="task-note-badge">{item.notes}</span>}
          </div>
        </div>
        {!viewMode && <button type="button" className="icon-button-danger remove-task" onClick={() => onUpdate({ items: items.filter(e=>e.id!==item.id) })} title="Remove task" aria-label="Remove task"><X size={14}/></button>}
      </article>)}
    </div>
    {!viewMode && toolbarPortal(active, <div className="editor-toolbar topbar-editor-tools" aria-label="Task section tools"><button type="button" className="toolbar-button" onClick={() => onUpdate({ items: [...items, { id: makeId(), text: '', completed: false, priority: 'normal', dueDate: '', notes: '' }] })} title="Add task" aria-label="Add task"><Plus size={15}/></button>{done>0&&<button type="button" className="toolbar-button" onClick={() => onUpdate({ items: items.filter(i=>!i.completed) })} title="Clear completed tasks" aria-label="Clear completed tasks"><Trash2 size={15}/></button>}</div>)}
  </div>;
}

// ─── Color Palette ─────────────────────────────────────────────────────────────
function ColorPalette({ block, onUpdate, viewMode, active = false }) {
  const [copied, setCopied] = useState('');
  const swatches = block.swatches || [];
  const patch = (id, ch) => onUpdate({ swatches: swatches.map(s => s.id===id ? {...s,...ch} : s) });
  const copy = async (text, key) => { setCopied(await copyText(text)?key:'fail'); setTimeout(()=>setCopied(''),1600); };
  const addScale = s => { const tones=[-.42,-.2,0,.18,.38].map((t,i)=>({id:makeId(),hex:shadeColor(s.hex,t),label:`${s.label||'Tone'} ${i+1}`,usage:s.usage||'Brand'})); onUpdate({swatches:[...swatches,...tones]}); };
  return <div className="palette-library">
    {!viewMode && toolbarPortal(active, <div className="editor-toolbar topbar-editor-tools" aria-label="Color section tools">
      <button type="button" className="toolbar-button" onClick={()=>copy(swatches.map(s=>s.hex).join('\n'),'palette')} title={copied==='palette'?'Copied colors':'Copy all HEX values'} aria-label="Copy all colors"><Copy size={15}/></button>
      <button type="button" className="toolbar-button is-accent" onClick={()=>onUpdate({swatches:[...swatches,{id:makeId(),hex:'#6D28D9',label:'New color',usage:'Brand'}]})} title="Add color" aria-label="Add color"><Plus size={15}/></button>
    </div>)}
    <div className="color-grid">
      {swatches.map(swatch => <article className="color-card" key={swatch.id}>
        <div className="color-preview" style={{'--color-swatch': /^#[0-9a-f]{6}$/i.test(swatch.hex)?swatch.hex:'#777'}}><span>{swatch.hex}</span></div>
        {!viewMode && <div className="color-edit-grid">
          <label className="color-picker-label"><span>Color</span><input aria-label="Color" type="color" value={/^#[0-9a-f]{6}$/i.test(swatch.hex)?swatch.hex:'#777'} onChange={e=>patch(swatch.id,{hex:e.target.value.toUpperCase()})}/></label>
          <label><span>HEX</span><input aria-label="Hex" value={swatch.hex||''} onChange={e=>patch(swatch.id,{hex:e.target.value})} className="surface-input" placeholder="#6D28D9"/></label>
          <label><span>Name</span><input aria-label="Name" value={swatch.label||''} onChange={e=>patch(swatch.id,{label:e.target.value})} className="surface-input"/></label>
          <label><span>Use</span><select aria-label="Usage" value={swatch.usage||'Brand'} onChange={e=>patch(swatch.id,{usage:e.target.value})} className="surface-input">{['Brand','Primary','Accent','Background','Text','Status','Other'].map(v=><option key={v}>{v}</option>)}</select></label>
        </div>}
        {viewMode && <div className="color-view-meta"><strong>{swatch.label}</strong><span className="resource-tag">{swatch.usage}</span></div>}
        <div className="color-card-actions">
          {!viewMode && <><button type="button" className="icon-button" aria-label={`Create color scale from ${swatch.label}`} title="Create color scale" onClick={()=>addScale(swatch)}><Wand2 size={14}/></button><button type="button" className="icon-button-danger" aria-label={`Remove ${swatch.label}`} title="Remove color" onClick={()=>onUpdate({swatches:swatches.filter(s=>s.id!==swatch.id)})}><Trash2 size={14}/></button></>}
          <button type="button" className="icon-button ml-auto" aria-label={copied===swatch.id?'Copied HEX':'Copy HEX'} title={copied===swatch.id?'Copied':'Copy HEX'} onClick={()=>copy(swatch.hex,swatch.id)}>{copied===swatch.id?<Check size={14}/>:<Copy size={14}/>}</button>
        </div>
      </article>)}
    </div>
    {!swatches.length && <div className="resource-empty">Start your palette with a brand color.</div>}
  </div>;
}

// ─── Font Library ─────────────────────────────────────────────────────────────
function FontLibrary({ block, onUpdate, viewMode, active = false, apiKey = '' }) {
  const fonts = block.fonts || [];
  const popularFonts = ['Inter','Roboto','Open Sans','Lato','Montserrat','Poppins','Oswald','Merriweather','Playfair Display','Source Code Pro','Nunito','Raleway','Outfit','DM Sans','Roboto Mono','Work Sans','Lora','Manrope'];
  const [catalog, setCatalog] = useState(popularFonts);
  const [fontQuery, setFontQuery] = useState('');
  const [catalogStatus, setCatalogStatus] = useState('');
  useEffect(() => {
    if (!active || viewMode) return;
    if (!apiKey) { setCatalog(popularFonts); setCatalogStatus('Add a Google Fonts API key in Settings to search the full catalog.'); return; }
    const controller = new AbortController(); setCatalogStatus('Loading Google Fonts…');
    const timer = setTimeout(() => fetch(`https://www.googleapis.com/webfonts/v1/webfonts?key=${encodeURIComponent(apiKey)}&sort=popularity`, { signal:controller.signal })
      .then(response => { if (!response.ok) throw new Error('Google Fonts request failed'); return response.json(); })
      .then(data => { setCatalog((data.items||[]).map(item=>item.family)); setCatalogStatus(''); })
      .catch(error => { if (error.name!=='AbortError') { setCatalog(popularFonts); setCatalogStatus('Could not load catalog. Check the API key and allowed website origin.'); } }), 450);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [apiKey, active, viewMode]);
  useEffect(() => {
    const families = [...new Set(fonts.map(font => font.family?.trim()).filter(Boolean))];
    families.forEach(family => {
      const id = `google-font-${family.toLowerCase().replace(/[^a-z0-9]+/g,'-')}`;
      if (document.getElementById(id)) return;
      const link = document.createElement('link');
      link.id = id; link.rel = 'stylesheet';
      link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g,'+')}&display=swap`;
      document.head.appendChild(link);
    });
  }, [fonts]);
  const patch = (id, ch) => onUpdate({ fonts: fonts.map(f => f.id===id ? {...f,...ch} : f) });
  const addFont = family => { if (!family) return; onUpdate({fonts:[...fonts,{id:makeId(),family,usage:'Body',weight:'Regular',sample:'The quick brown fox jumps over the lazy dog.'}]}); setFontQuery(''); };
  const matches = catalog.filter(family=>family.toLowerCase().includes(fontQuery.trim().toLowerCase())).slice(0,10);
  return <div className="font-library">
    {!viewMode && toolbarPortal(active, <div className="editor-toolbar topbar-editor-tools font-toolbar" aria-label="Font section tools">
      <div className="font-search-wrap"><Search size={14}/><input value={fontQuery} onChange={e=>setFontQuery(e.target.value)} placeholder="Search Google Fonts…" aria-label="Search Google Fonts"/>
        {fontQuery && <div className="font-search-results" role="listbox">{matches.length ? matches.map(family=><button type="button" key={family} role="option" onClick={()=>addFont(family)}><span style={{fontFamily:`'${family}',sans-serif`}}>{family}</span><Plus size={13}/></button>) : <span className="font-search-empty">No matching fonts</span>}</div>}
      </div>
      {catalogStatus && <span className="font-catalog-status" title={catalogStatus}>{apiKey?'Catalog status':'Full catalog needs an API key'}</span>}
    </div>)}
    <div className="font-grid">
      {fonts.map(font => <article className="font-card" key={font.id}>
        {!viewMode && <div className="font-controls">
          <label><span>Family</span><input aria-label="Font family" list="font-family-options" value={font.family||''} onChange={e=>patch(font.id,{family:e.target.value})} className="surface-input" placeholder="Choose or type a font"/></label>
          <label><span>Role</span><select aria-label="Role" value={font.usage||'Body'} onChange={e=>patch(font.id,{usage:e.target.value})} className="surface-input">{['Display','Heading','Subheading','Body','UI','Code','Caption','Other'].map(r=><option key={r}>{r}</option>)}</select></label>
          <label><span>Weight</span><select aria-label="Weight" value={font.weight||'Regular'} onChange={e=>patch(font.id,{weight:e.target.value})} className="surface-input">{['Regular','Medium','Semibold','Bold','Black'].map(w=><option key={w}>{w}</option>)}</select></label>
        </div>}
        <datalist id="font-family-options">{[...popularFonts,'Arial','Georgia','Verdana','Trebuchet MS','Times New Roman','Courier New','system-ui'].map(n=><option key={n} value={n}/>)}</datalist>
        <div className="font-preview">
          <div><span>{font.usage||'Body'} · {font.weight||'Regular'}</span>{!viewMode&&<button type="button" className="icon-button-danger" title="Remove font" aria-label="Remove font" onClick={()=>onUpdate({fonts:fonts.filter(f=>f.id!==font.id)})}><Trash2 size={14}/></button>}</div>
          <p style={{fontFamily:font.family||'inherit',fontWeight:font.weight==='Bold'||font.weight==='Black'?700:font.weight==='Semibold'?600:font.weight==='Medium'?500:400}}>{font.sample||'The quick brown fox jumps over the lazy dog.'}</p>
        </div>
        {!viewMode && <input aria-label="Preview text" value={font.sample||''} onChange={e=>patch(font.id,{sample:e.target.value})} className="surface-input sample-input" placeholder="Edit sample text"/>}
      </article>)}
    </div>
    {!fonts.length && <div className="resource-empty">Add a type style to build your font library.</div>}
  </div>;
}

// ─── Link Library ─────────────────────────────────────────────────────────────
function LinkLibrary({ block, onUpdate, viewMode, active = false }) {
  const links = block.links || [];
  const [categoryFilter, setCategoryFilter] = useState('All');
  const categories = ['All', ...new Set(links.map(link=>link.category||'Website'))];
  const shownLinks = links.map((link,idx)=>({link,idx})).filter(({link})=>categoryFilter==='All'||(link.category||'Website')===categoryFilter);
  const patch = (id, ch) => onUpdate({ links: links.map(l => l.id===id ? {...l,...ch} : l) });
  const addLink = () => onUpdate({links:[...links,{id:makeId(),url:'',platform:'',category:'Website',description:''}]});
  return <div className="link-library">
    {!viewMode && toolbarPortal(active, <div className="editor-toolbar topbar-editor-tools link-toolbar"><div className="link-filter-pills" aria-label="Filter links by category">{categories.map(category=><button type="button" key={category} className={categoryFilter===category?'active':''} onClick={()=>setCategoryFilter(category)}>{category}</button>)}</div><button type="button" className="toolbar-button is-accent" onClick={addLink} title="Add link" aria-label="Add link"><Plus size={15}/></button></div>)}
    <div className="link-list">
      {shownLinks.map(({link,idx}) => { const href = normalizeLinkUrl(link.url);
        return <article className="link-card" key={link.id}>
          <span className="link-index">{String(idx+1).padStart(2,'0')}</span>
          <div className="link-fields">
            <div className="link-first-row">
              {viewMode
                ? <strong className="link-title-input">{link.platform || 'Link'}</strong>
                : <input aria-label="Label" value={link.platform||''} onChange={e=>patch(link.id,{platform:e.target.value})} className="surface-input link-title-input" placeholder="Name this link"/>
              }
              {!viewMode && <select aria-label="Category" value={link.category||'Website'} onChange={e=>patch(link.id,{category:e.target.value})} className="surface-input">{['Website','Documentation','Social','Design','Reference','Other',...categories.filter(c=>!['All','Website','Documentation','Social','Design','Reference','Other'].includes(c))].map(c=><option key={c}>{c}</option>)}</select>}
              {viewMode && <span className="link-category-tag">{link.category||'Website'}</span>}
            </div>
            {!viewMode && <input aria-label="URL" type="text" inputMode="url" value={link.url||''} onChange={e=>patch(link.id,{url:e.target.value})} onBlur={e=>{const n=normalizeLinkUrl(e.target.value);if(n)patch(link.id,{url:n});}} className="surface-input link-url-input" placeholder="google.com or https://example.com"/>}
            {!viewMode && <input aria-label="Link description" value={link.description||''} onChange={e=>patch(link.id,{description:e.target.value})} className="surface-input link-description-input" placeholder="Add a short note (optional)"/>}
            {viewMode && link.description && <p className="link-description">{link.description}</p>}
            {link.url && !href && !viewMode && <span className="form-error-inline">Enter a valid URL.</span>}
            {href && <a className="link-preview" href={href} target="_blank" rel="noopener noreferrer">{href}<span>↗</span></a>}
          </div>
          <div className="link-actions">
            {href && <a className="icon-button" href={href} target="_blank" rel="noopener noreferrer" aria-label={`Open ${link.platform||'link'}`}><LinkIcon size={15}/></a>}
            {!viewMode && <button type="button" className="icon-button-danger" aria-label="Remove" onClick={()=>onUpdate({links:links.filter(l=>l.id!==link.id)})}><Trash2 size={15}/></button>}
          </div>
        </article>;
      })}
    </div>
    {!links.length && <div className="resource-empty">Add a reference link to keep it close to your workspace.</div>}
  </div>;
}

// ─── Table ─────────────────────────────────────────────────────────────────────
function WorkspaceTable({ block, onUpdate, viewMode, active = false }) {
  const rows = block.rows || [['Column 1','Column 2'],['','']];
  const colCount = rows[0]?.length || 1;
  const setCell = (r,c,v) => { const next = rows.map(row=>[...row]); next[r][c]=v; onUpdate({rows:next}); };
  const removeRow = ri => { if (rows.length<=1) return; onUpdate({rows:rows.filter((_,i)=>i!==ri)}); };
  const removeCol = ci => { if (colCount<=1) return; onUpdate({rows:rows.map(row=>row.filter((_,i)=>i!==ci))}); };
  const exportCsv = () => { const csv=rows.map(row=>row.map(c=>`"${String(c).replace(/"/g,'""')}"`).join(',')).join('\r\n'); downloadBlob(new Blob([`\ufeff${csv}`],{type:'text/csv;charset=utf-8'}), 'xencynote-table.csv'); };
  return <div className="table-library">
    {!viewMode && toolbarPortal(active, <div className="editor-toolbar topbar-editor-tools" aria-label="Table section tools">
      <button type="button" className="toolbar-button" onClick={exportCsv} title="Export CSV" aria-label="Export CSV"><Download size={15}/></button>
      <button type="button" className="toolbar-button is-accent" onClick={()=>onUpdate({rows:[...rows,new Array(colCount).fill('')]})} title="Add row" aria-label="Add row"><List size={15}/><Plus size={11}/></button>
      <button type="button" className="toolbar-button is-accent" onClick={()=>onUpdate({rows:rows.map(r=>[...r,''])})} title="Add column" aria-label="Add column"><Layout size={15}/><Plus size={11}/></button>
    </div>)}
    <div className="overflow-x-auto">
      <table className="workspace-table">
        <thead><tr>
          {(rows[0]||[]).map((cell,col) => <th key={col}>
            <div className="table-head-cell">
              {viewMode ? <span>{cell}</span> : <input aria-label={`Col ${col+1}`} value={cell} onChange={e=>setCell(0,col,e.target.value)} placeholder={`Col ${col+1}`}/>}
              {!viewMode && colCount>1 && <button type="button" className="table-delete-button" onClick={()=>removeCol(col)} title={`Delete col ${col+1}`}><X size={11}/></button>}
            </div>
          </th>)}
          {!viewMode && <th className="table-action-col"/>}
        </tr></thead>
        <tbody>{rows.slice(1).map((row,ri) => <tr key={ri}>
          {row.map((cell,col) => <td key={col}>{viewMode ? <span>{cell}</span> : <input aria-label={`R${ri+2}C${col+1}`} value={cell} onChange={e=>setCell(ri+1,col,e.target.value)}/>}</td>)}
          {!viewMode && <td className="table-action-col"><button type="button" className="table-delete-button" onClick={()=>removeRow(ri+1)} title={`Delete row ${ri+1}`}><X size={11}/></button></td>}
        </tr>)}</tbody>
      </table>
    </div>
  </div>;
}

// ─── Logo / Images ─────────────────────────────────────────────────────────────
function LogoBlock({ block, onUpdate, viewMode, active = false }) {
  const input = useRef(null);
  const [busy, setBusy]   = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);
  const [detailsOpen, setDetailsOpen] = useState({});
  const [activeGroup, setActiveGroup] = useState('All');
  // The section opens on group stacks; selecting a group opens its thumbnail gallery.
  const showingGroups = activeGroup === 'All';
  useEffect(() => {
    if (!preview) return;
    const kd = e => { if (e.key==='Escape') setPreview(null); };
    window.addEventListener('keydown', kd); return () => window.removeEventListener('keydown', kd);
  }, [preview]);
  const upload = e => {
    const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
    if (!['image/png','image/jpeg','image/webp','image/gif','image/avif','image/svg+xml'].includes(file.type) || file.size>5*1024*1024) { setError('Use PNG, JPG, WEBP, GIF, AVIF, or SVG under 5MB.'); return; }
    setBusy(true); setError(''); const reader = new FileReader();
    reader.onload = () => { const group=activeGroup==='All'?'General':activeGroup; onUpdate({images:[...(block.images||[]),{id:makeId(),name:file.name,alt:'',usage:'General',group,caption:'',url:String(reader.result)}]}); setBusy(false); };
    reader.onerror = () => { setError('Could not read this image.'); setBusy(false); };
    reader.readAsDataURL(file);
  };
  const patch = (id, p) => onUpdate({ images: (block.images||[]).map(img => img.id===id ? {...img,...p} : img) });
  const images = block.images||[];
  const groups = [...new Set(['General', ...(block.groups||[]), ...images.map(img=>(img.group||img.usage||'General').trim()||'General')])];
  const groupedImages = group => images.filter(img=>(img.group||img.usage||'General').trim()===group);
  const addImage = () => input.current?.click();
  const removeImage = image => {
    onUpdate({images:images.filter(item=>item.id!==image.id)});
    if (preview?.id===image.id) setPreview(null);
  };
  const addGroup = () => {
    const name = prompt('Name this image group');
    const normalized = String(name||'').trim().slice(0,48);
    if (!normalized) return;
    const nextGroups = [...new Set([...(block.groups||[]), normalized])];
    onUpdate({groups:nextGroups}); setActiveGroup('All');
  };
  const removeGroup = () => {
    if (activeGroup==='All'||activeGroup==='General') return;
    if (!confirm(`Remove “${activeGroup}” group? Its images will move to General.`)) return;
    onUpdate({groups:(block.groups||[]).filter(group=>group!==activeGroup),images:images.map(img=>(img.group||img.usage||'General').trim()===activeGroup?{...img,group:'General'}:img)});
    setActiveGroup('All');
  };
  return <div className="resource-library">
    {!viewMode && toolbarPortal(active, <div className="editor-toolbar topbar-editor-tools image-toolbar" aria-label="Image gallery tools">
      <button type="button" className="toolbar-button" onClick={addGroup} title="Add image group" aria-label="Add image group"><Plus size={15}/></button>
      {!showingGroups&&<button type="button" className="toolbar-button" onClick={()=>setActiveGroup('All')} title="Back to image groups" aria-label="Back to image groups"><ChevronDown className="rotate-90" size={15}/></button>}
      {!showingGroups&&activeGroup!=='General'&&<button type="button" className="toolbar-button" onClick={removeGroup} title={`Remove ${activeGroup} group`} aria-label={`Remove ${activeGroup} group`}><Trash2 size={14}/></button>}
      <button type="button" className="toolbar-button is-accent" onClick={addImage} disabled={busy} title="Add image" aria-label="Add image"><Plus size={15}/></button>
    </div>)}
    {error && <div role="alert" className="form-error">{error}</div>}
    <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml" onChange={upload} className="hidden"/>
    <div className={`resource-grid ${showingGroups?'is-stack':''}`}>
      {showingGroups ? groups.map(group=>{const album=groupedImages(group);return <button type="button" key={group} className="gallery-stack-card" onClick={()=>setActiveGroup(group)} aria-label={`Open ${group} gallery with ${album.length} images`}>
        <span className={`gallery-stack-art ${album.length?'':'is-empty'}`} aria-hidden="true">{album.slice(0,3).map((img,index)=><img key={img.id} src={img.url} alt="" style={{'--stack-index':index}}/>)}{!album.length&&<ImageIcon size={28}/>}<span className="gallery-stack-count">{album.length}</span></span>
        <span className="gallery-stack-info"><strong>{group}</strong><span>{album.length} {album.length===1?'image':'images'}</span><ChevronRight size={16}/></span>
      </button>;}) : <>
      <div className="gallery-current-group"><button type="button" className="quiet-button" onClick={()=>setActiveGroup('All')}><ChevronDown className="rotate-90" size={14}/> All groups</button><strong>{activeGroup}</strong><span>{groupedImages(activeGroup).length} {groupedImages(activeGroup).length===1?'image':'images'}</span></div>
      {images.filter(img=>(img.group||img.usage||'General').trim()===activeGroup).map(img => <article key={img.id} className="resource-card">
        <div className="resource-preview">
          <img src={img.url} alt={img.alt||img.name} loading="lazy" onClick={()=>setPreview(img)}/>
          <button type="button" onClick={()=>setPreview(img)} className="resource-zoom-button" title="Preview" aria-label={`Preview ${img.name}`}><Maximize2 size={12}/></button>
          {!viewMode && <button type="button" onClick={()=>removeImage(img)} className="resource-delete-button" title={`Delete ${img.name}`} aria-label={`Delete ${img.name}`}><Trash2 size={14}/></button>}
        </div>
        <div className="resource-meta">
          {viewMode
            ? <strong>{img.name}</strong>
            : <input aria-label="Image name" value={img.name||''} onChange={e=>patch(img.id,{name:e.target.value})} className="surface-input w-full rounded-lg border p-2 text-sm font-bold"/>
          }
          {viewMode && img.caption && <p className="resource-caption">{img.caption}</p>}
          {!viewMode && <details className="image-details" open={Boolean(detailsOpen[img.id])} onToggle={e=>setDetailsOpen(old=>({...old,[img.id]:e.currentTarget.open}))}>
            <summary>Image details</summary>
            <div className="image-detail-fields">
              <label><span>Purpose</span><select aria-label="Purpose" value={img.usage||'General'} onChange={e=>patch(img.id,{usage:e.target.value})} className="surface-input">{['General','Logo','Screenshot','Reference','Cover','Product','Avatar','Diagram'].map(k=><option key={k}>{k}</option>)}</select></label>
              <label><span>Gallery group</span><input aria-label="Gallery group" value={img.group||img.usage||'General'} onChange={e=>patch(img.id,{group:e.target.value})} className="surface-input" placeholder="Brand, Photos, Design…"/></label>
              <label><span>Alt text</span><input aria-label="Alt text" value={img.alt||''} onChange={e=>patch(img.id,{alt:e.target.value})} className="surface-input" placeholder="Describe this image"/></label>
              <label><span>Caption</span><input aria-label="Caption" value={img.caption||''} onChange={e=>patch(img.id,{caption:e.target.value})} className="surface-input" placeholder="Optional caption"/></label>
            </div>
          </details>}
          <div className="flex items-center justify-between gap-2">
            <span className="resource-tag">{img.usage||'General'}</span>
            {!viewMode && <button type="button" onClick={()=>removeImage(img)} className="icon-button-danger" title="Remove image" aria-label={`Remove ${img.name}`}><Trash2 size={14}/></button>}
          </div>
        </div>
      </article>)}</>}
    </div>
    {!(block.images||[]).length && <div className="resource-empty">Your image resources will appear here.</div>}
    {preview && <div className="lightbox-backdrop" role="dialog" aria-modal="true" aria-label={preview.name||'Image preview'} onClick={()=>setPreview(null)}>
      <div className="lightbox-dialog" onClick={e=>e.stopPropagation()}>
        <div className="lightbox-header"><div><strong>{preview.name||'Image preview'}</strong><span>{(preview.group||preview.usage||'General').trim()}</span></div><button type="button" onClick={()=>setPreview(null)} className="lightbox-close" aria-label="Close"><X size={16}/></button></div>
        <div className="lightbox-body"><button type="button" className="gallery-nav" aria-label="Previous image" onClick={()=>{const album=groupedImages((preview.group||preview.usage||'General').trim());const index=album.findIndex(img=>img.id===preview.id);setPreview(album[(index-1+album.length)%album.length]);}}><ChevronDown className="rotate-90" size={18}/></button><img src={preview.url} alt={preview.alt||preview.name}/><button type="button" className="gallery-nav" aria-label="Next image" onClick={()=>{const album=groupedImages((preview.group||preview.usage||'General').trim());const index=album.findIndex(img=>img.id===preview.id);setPreview(album[(index+1)%album.length]);}}><ChevronDown className="-rotate-90" size={18}/></button></div>
        <div className="gallery-counter">{preview.name} · {groupedImages((preview.group||preview.usage||'General').trim()).findIndex(img=>img.id===preview.id)+1} / {groupedImages((preview.group||preview.usage||'General').trim()).length}</div>
        {preview.caption && <p className="lightbox-caption">{preview.caption}</p>}
      </div>
    </div>}
  </div>;
}

// ─── Section Menu ─────────────────────────────────────────────────────────────
const SECTION_MENU = [
  ['text','NOTE',FileText],['code','CODE',Code2],['checklist','TASKS',CheckSquare],
  ['color','COLORS',Droplet],['font','FONTS',Type],['logo','IMAGES',ImageIcon],
  ['link','LINKS',LinkIcon],['table','TABLE',Table],
];

// ─── Context Topbar Toolbar ────────────────────────────────────────────────────
function ContextToolbar({ activeSectionId, blocks, viewMode, setViewMode, globalNoteRef }) {
  // Find which section type is active
  const activeBlock = blocks.find(b => b.id === activeSectionId);
  const activeType  = activeSectionId === 'quick-note' ? 'text' : activeBlock?.type;

  if (viewMode) return null; // in view mode no inline edit tools shown in bar

  if (activeType === 'text') {
    // Show compact formatting hints in topbar
    return <div className="context-tools-inline flex items-center gap-1">
      <span className="topbar-section-type"><FileText size={12}/> NOTE</span>
      <span className="topbar-hint">Use the editor toolbar below to format</span>
    </div>;
  }
  if (activeType === 'code') {
    return <div className="context-tools-inline flex items-center gap-1">
      <span className="topbar-section-type"><Code2 size={12}/> CODE</span>
      <span className="topbar-hint">Tab to indent · Highlight toggle per snippet</span>
    </div>;
  }
  if (activeType === 'checklist') {
    return <div className="context-tools-inline flex items-center gap-1">
      <span className="topbar-section-type"><CheckSquare size={12}/> TASKS</span>
      <span className="topbar-hint">Click checkbox to complete a task</span>
    </div>;
  }
  if (activeType === 'color') {
    return <div className="context-tools-inline flex items-center gap-1">
      <span className="topbar-section-type"><Droplet size={12}/> COLORS</span>
      <span className="topbar-hint">Pick a color · Build tonal scale</span>
    </div>;
  }
  if (activeType === 'table') {
    return <div className="context-tools-inline flex items-center gap-1">
      <span className="topbar-section-type"><Table size={12}/> TABLE</span>
      <span className="topbar-hint">Add rows / columns · Export CSV</span>
    </div>;
  }
  return null;
}

// ─── App ──────────────────────────────────────────────────────────────────────
export default function App() {
  const [blocks,     setBlocks]     = useState([]);
  const [globalNote, setGlobalNote] = useState('');
  const [globalNoteTitle, setGlobalNoteTitle] = useState('QUICK NOTE');
  const [brandName,  setBrandName]  = useState('My Workspace');
  const [loading,    setLoading]    = useState(true);
  const [saving,     setSaving]     = useState(false);
  const [dirty,      setDirty]      = useState(false);
  const [status,     setStatus]     = useState('');
  const [lastSaved,  setLastSaved]  = useState(null);
  const [preferences, setPreferences] = useState(readPreferences);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [viewMode,  setViewMode]  = useState(false);
  const [search,    setSearch]    = useState('');
  const [activeSectionId, setActiveSectionId] = useState('quick-note');
  const searchRef = useRef(null);
  const fileInputRef = useRef(null);
  const revision  = useRef(0);
  const saveQueue = useRef(Promise.resolve());
  const shortcutRef = useRef({ save: ()=>{}, exportPdf: ()=>{} });

  const setPreference = (k, v) => setPreferences(cur => normalizePreferences({...cur,[k]:v}));
  const resolvedTheme = preferences.theme==='system' ? (window.matchMedia?.('(prefers-color-scheme: dark)').matches?'dark':'light') : preferences.theme;
  const accent = ACCENTS[preferences.accent];

  // system dark tracking
  const [systemDark, setSystemDark] = useState(() => window.matchMedia?.('(prefers-color-scheme: dark)').matches || false);
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)'); if (!media) return;
    const upd = e => setSystemDark(e.matches);
    media.addEventListener?.('change', upd); return () => media.removeEventListener?.('change', upd);
  }, []);

  // persist preferences
  useEffect(() => { try { localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences)); } catch { /* */ } }, [preferences]);

  // keyboard shortcuts
  useEffect(() => {
    const handler = e => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k==='s') { e.preventDefault(); shortcutRef.current.save(); }
      else if (k===',') { e.preventDefault(); setSettingsOpen(o=>!o); }
      else if (k==='e' && e.shiftKey) { e.preventDefault(); shortcutRef.current.exportPdf(); }
      else if (k==='k') { e.preventDefault(); searchRef.current?.focus(); searchRef.current?.select(); }
    };
    window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler);
  }, []);

  // scroll-based active section
  useEffect(() => {
    let frame = 0;
    const update = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => {
      const sections = [...document.querySelectorAll('.workspace-content [data-section-id]')];
      if (!sections.length) return;
      const visible = sections.map(section=>({section,rect:section.getBoundingClientRect()})).filter(item=>item.rect.bottom>68&&item.rect.top<window.innerHeight);
      const atPageBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 8;
      const active = atPageBottom && visible.length ? visible[visible.length-1].section
        : visible.length ? visible.reduce((best,item)=>Math.abs(item.rect.top-68)<Math.abs(best.rect.top-68)?item:best).section
        : sections[0];
      setActiveSectionId(active.dataset.sectionId||'quick-note');
    }); };
    update(); window.addEventListener('scroll', update, {passive:true}); window.addEventListener('resize', update);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('scroll', update); window.removeEventListener('resize', update); };
  }, [blocks, search]);

  // load workspace
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        let data = await loadWorkspace();
        if (!data) { try { const old = JSON.parse(localStorage.getItem(LEGACY_KEY)||'null'); if (old) data = old; } catch { /* */ } }
        if (!active) return;
        const nextBlocks = Array.isArray(data?.blocks) ? data.blocks.map(normalizeBlock).filter(Boolean) : [];
        setBlocks(nextBlocks.length ? nextBlocks : [makeBlock('text')]);
        setGlobalNote(sanitizeHtml(data?.globalNote||''));
        setGlobalNoteTitle(String(data?.globalNoteTitle||'QUICK NOTE').slice(0,120));
        setBrandName(String(data?.brandName||'My Workspace').slice(0,120));
        setStatus(data ? 'Workspace loaded from this device.' : 'New workspace ready.');
      } catch { if (active) setStatus('Could not load workspace.'); }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, []);

  const markDirty = useCallback(() => { revision.current += 1; setDirty(true); setStatus('Unsaved changes'); }, []);
  const updateBlock = useCallback((id, patch) => { setBlocks(cur => cur.map(b => b.id===id ? {...b,...patch} : b)); markDirty(); }, [markDirty]);
  const addBlock    = type => { setBlocks(cur => [...cur, makeBlock(type)]); markDirty(); };
  const deleteBlock = id  => { if (confirm('Delete this section?')) { setBlocks(cur=>cur.filter(b=>b.id!==id)); markDirty(); } };
  const duplicateBlock = id => {
    setBlocks(cur => {
      const idx = cur.findIndex(b=>b.id===id); if (idx<0) return cur;
      const clone = JSON.parse(JSON.stringify(cur[idx]));
      const remap = v => { if (v&&typeof v==='object') Object.keys(v).forEach(k => { if (k==='id') v[k]=makeId(); else remap(v[k]); }); };
      clone.id = makeId(); remap(clone); clone.title = `${clone.title} COPY`;
      const next = [...cur]; next.splice(idx+1,0,clone); return next;
    });
    markDirty();
  };
  const moveBlock = (id, dir) => {
    setBlocks(cur => {
      const idx = cur.findIndex(b=>b.id===id), tgt = idx+dir;
      if (idx<0||tgt<0||tgt>=cur.length) return cur;
      const next = [...cur]; [next[idx],next[tgt]] = [next[tgt],next[idx]]; return next;
    });
    markDirty();
  };
  const jumpToSection = id => {
    document.querySelector(`.workspace-content [data-section-id="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior:'smooth', block:'start' });
  };

  // save
  const save = useCallback(() => {
    if (!dirty || loading) return;
    const ver = revision.current;
    const snap = { version:1, brandName, globalNoteTitle, globalNote, blocks, savedAt: new Date().toISOString() };
    setSaving(true); setStatus('Saving…');
    saveQueue.current = saveQueue.current.catch(()=>{}).then(() => saveWorkspace(snap));
    saveQueue.current
      .then(() => { setLastSaved(new Date()); if (revision.current===ver) { setDirty(false); setStatus('Saved on this device'); } })
      .catch(() => setStatus('Could not save. Check browser storage space.'))
      .finally(() => setSaving(false));
  }, [blocks, brandName, dirty, globalNote, globalNoteTitle, loading]);

  useEffect(() => {
    if (!dirty || loading || !preferences.autosave) return;
    const t = setTimeout(save, preferences.autosaveDelay); return () => clearTimeout(t);
  }, [dirty, loading, save, preferences.autosave, preferences.autosaveDelay]);

  // ── Export: plain JSON backup ─────────────────────────────────────────────
  const exportJson = useCallback(() => {
    const payload = { format:'xencynote-local-workspace', version:1, exportedAt:new Date().toISOString(), brandName, globalNoteTitle, globalNote, blocks, preferences:preferencesForExport(preferences) };
    downloadBlob(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}), `${safeFilename(brandName)}.json`);
  }, [blocks, brandName, globalNote, globalNoteTitle, preferences]);

  // ── Export: plain text ─────────────────────────────────────────────────────
  const exportTxt = useCallback(() => {
    const noteDiv = document.createElement('div'); noteDiv.innerHTML = sanitizeHtml(globalNote);
    let text = `${brandName}\n${'='.repeat(brandName.length)}\n\n${globalNoteTitle}\n${noteDiv.textContent || ''}\n`;
    blocks.forEach(b => { text += blockToPlainText(b); });
    downloadBlob(new Blob([text],{type:'text/plain;charset=utf-8'}), `${safeFilename(brandName)}.txt`);
  }, [blocks, brandName, globalNote, globalNoteTitle]);

  // ── Export: print / PDF ────────────────────────────────────────────────────
  const exportPdf = () => {
    const wasViewMode = viewMode;
    if (!wasViewMode) flushSync(() => setViewMode(true));
    const restoreView = () => { if (!wasViewMode) setViewMode(false); };
    window.addEventListener('afterprint', restoreView, { once:true });
    window.print();
  };

  shortcutRef.current = { save, exportPdf };

  // ── Import ─────────────────────────────────────────────────────────────────
  const handleImport = e => {
    const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
    if (file.size > 25*1024*1024) { setStatus('File too large (max 25 MB).'); return; }
    const reader = new FileReader();
    reader.onload = ev => {
      try {
        const data = JSON.parse(ev.target.result);
        if (!Array.isArray(data.blocks)) throw new Error('No sections found');
        if (!confirm('Import and replace current workspace?')) return;
        setBlocks(data.blocks.map(normalizeImportedBlock).filter(Boolean));
        setGlobalNote(sanitizeHtml(data.globalNote||''));
        setGlobalNoteTitle(String(data.globalNoteTitle||'QUICK NOTE').slice(0,120));
        setBrandName(String(data.brandName||'Imported Workspace').slice(0,120));
        if (data.preferences) setPreferences(normalizePreferences({ ...data.preferences, googleFontsApiKey: preferences.googleFontsApiKey || '' }));
        markDirty(); setStatus('Imported. Saving…');
      } catch { setStatus('Invalid XencyNote file.'); }
    };
    reader.onerror = () => setStatus('Could not read file.');
    reader.readAsText(file);
  };

  if (loading) return <div data-theme={resolvedTheme} className="app-shell min-h-screen flex items-center justify-center font-black tracking-widest">OPENING YOUR WORKSPACE…</div>;

  const query           = search.trim().toLowerCase();
  const matchesGlobalNote = !query || sanitizeHtml(globalNote).replace(/<[^>]+>/g,' ').toLowerCase().includes(query);
  const visibleBlocks   = blocks.filter(b => !query || blockSearchText(b).includes(query));
  const matchedCount    = visibleBlocks.length + (query&&matchesGlobalNote?1:0);
  const themeResolved   = preferences.theme==='system' ? (systemDark?'dark':'light') : preferences.theme;
  const activeBlock = blocks.find(block=>block.id===activeSectionId);
  const activeLabel = activeSectionId==='quick-note' ? globalNoteTitle : activeBlock?.title || activeBlock?.type?.toUpperCase() || 'WORKSPACE';

  return <div data-theme={themeResolved} data-viewmode={viewMode?'1':undefined} style={{'--accent':accent.value,'--accent-soft':accent.soft,'--editor-font-size':`${preferences.fontSize}px`}} className="app-shell app-layout min-h-screen font-sans">

    {/* ── Sidebar ── */}
    <aside className="app-sidebar">
      <div className="sidebar-brand"><span className="app-mark rounded-xl p-2 text-white"><Layout size={18}/></span><div><strong>XencyNote</strong><small>PRIVATE WORKSPACE</small></div></div>
      <label className="sidebar-workspace-label" htmlFor="workspace-name">WORKSPACE</label>
      <input id="workspace-name" aria-label="Workspace name" value={brandName} maxLength={120} onChange={e=>{setBrandName(e.target.value);markDirty();}} className="workspace-name sidebar-workspace-name" placeholder="Workspace name"/>

      <div className="sidebar-actions sidebar-utilities">
        {/* Import */}
        <button type="button" onClick={()=>fileInputRef.current?.click()} className="side-action" title="Import (.xnote or .json)"><Upload size={15}/><span>Import</span></button>
        <input ref={fileInputRef} type="file" onChange={handleImport} className="hidden" accept="application/json,.json,.xnote"/>
        {/* Export dropdown */}
        <div className="side-action-wrap">
          <button type="button" onClick={()=>setExportMenuOpen(o=>!o)} className={`side-action ${exportMenuOpen?'active':''}`} title="Export workspace"><Download size={15}/><span>Export</span></button>
          {exportMenuOpen && <div className="export-menu" role="menu">
            <button type="button" role="menuitem" onClick={()=>{exportJson();setExportMenuOpen(false);}} className="export-menu-item"><FileText size={14}/><span>JSON backup</span></button>
            <button type="button" role="menuitem" onClick={()=>{exportTxt();setExportMenuOpen(false);}} className="export-menu-item"><FileText size={14}/><span>Plain text (.txt)</span></button>
            <button type="button" role="menuitem" onClick={()=>{exportPdf();setExportMenuOpen(false);}} className="export-menu-item"><Download size={14}/><span>Export PDF</span></button>
          </div>}
        </div>
        <button type="button" onClick={()=>setViewMode(true)} className="side-action" title="View workspace" aria-label="View workspace"><Eye size={15}/><span>View</span></button>
        <button type="button" onClick={save} disabled={!dirty||saving} className="side-action tablet-save-action" title={saving?'Saving…':dirty?'Save workspace':'Workspace saved'} aria-label="Save workspace"><Save size={15}/><span>Save</span></button>
        <button type="button" onClick={()=>setSettingsOpen(o=>!o)} className={`side-action ${settingsOpen?'active':''}`} title="Settings (Ctrl+,)"><Settings size={15}/><span>Settings</span></button>
      </div>

      <div className="sidebar-save-row sidebar-bottom-save">
        <span className={`save-indicator ${saving?'saving':dirty?'unsaved':'saved'}`}/>
        <span className="save-label">{saving?'Saving…':dirty?'Unsaved':lastSaved?`Saved ${lastSaved.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}`:'On this device'}</span>
        <button type="button" onClick={save} disabled={!dirty||saving} className="save-button"><Save size={13}/><span>Save</span></button>
      </div>
      <p className="sidebar-storage-copy sidebar-bottom-copy">{preferences.autosave?'Autosaves on this device.':'Autosave off — save manually.'}</p>
      {status && <p role="status" className="sidebar-status sidebar-bottom-status">{status}</p>}

      {settingsOpen && <div className="settings-panel sidebar-settings">
        <div className="settings-heading"><h2>Settings</h2><button onClick={()=>setSettingsOpen(false)} className="icon-button" aria-label="Close settings"><X size={14}/></button></div>
        <label className="setting-field"><span>Appearance</span><select value={preferences.theme} onChange={e=>setPreference('theme',e.target.value)} className="surface-input"><option value="light">Light</option><option value="dark">Dark</option><option value="system">System</option></select></label>
        <label className="setting-field"><span>Google Fonts API key</span><input type="password" autoComplete="off" value={preferences.googleFontsApiKey||''} onChange={e=>setPreference('googleFontsApiKey',e.target.value.trim())} className="surface-input" placeholder="Optional · for full font search"/><small>Restrict the key to your site in Google Cloud Console.</small></label>
        <div className="setting-field"><span>Accent</span><div className="flex gap-2">{Object.entries(ACCENTS).map(([k,c])=><button key={k} type="button" aria-label={c.label} aria-pressed={preferences.accent===k} onClick={()=>setPreference('accent',k)} className={`accent-swatch ${preferences.accent===k?'selected':''}`} style={{'--swatch':c.value}} title={c.label}/>)}</div></div>
        <label className="setting-field"><span>Font size · {preferences.fontSize}px</span><input type="range" min="14" max="20" value={preferences.fontSize} onChange={e=>setPreference('fontSize',e.target.value)}/></label>
        <label className="setting-field"><span>Autosave</span><select value={preferences.autosave?String(preferences.autosaveDelay):'off'} onChange={e=>{if(e.target.value==='off')setPreference('autosave',false);else{setPreference('autosaveDelay',Number(e.target.value));setPreference('autosave',true);}}} className="surface-input"><option value="off">Off</option><option value="300">0.3 s</option><option value="700">0.7 s</option><option value="1200">1.2 s</option></select></label>
        <div className="shortcut-help"><strong>Shortcuts</strong><span>Undo · Ctrl+Z</span><span>Redo · Ctrl+Shift+Z</span><span>Save · Ctrl+S</span><span>Settings · Ctrl+,</span><span>Export · Ctrl+Shift+E</span></div>
      </div>}

      <div className="sidebar-tools-heading sidebar-create-heading">CREATE</div>
      <nav className="sidebar-tools sidebar-create-tools" aria-label="Add section">{SECTION_MENU.map(([type,label,Icon])=><button type="button" key={type} onClick={()=>addBlock(type)} className="sidebar-tool"><Icon size={16}/><span>{label}</span><span className="tool-add">+</span></button>)}</nav>

      <div className="sidebar-tools-heading sidebar-sections-heading">SECTIONS</div>
      <nav className="sidebar-outline sidebar-section-list" aria-label="Jump to section">
        {(!query||matchesGlobalNote) && <button type="button" onClick={()=>jumpToSection('quick-note')} className={`sidebar-outline-item ${activeSectionId==='quick-note'?'active':''}`}><FileText size={13}/><span>QUICK NOTE</span></button>}
        {visibleBlocks.map(block => { const Icon=SECTION_MENU.find(([t])=>t===block.type)?.[2]||FileText; return <button type="button" key={block.id} onClick={()=>jumpToSection(block.id)} className={`sidebar-outline-item ${activeSectionId===block.id?'active':''}`} title={block.title}><Icon size={13}/><span>{block.title||block.type.toUpperCase()}</span></button>; })}
      </nav>

      <div className="sidebar-spacer" aria-hidden="true"/>
      <div className="sidebar-foot"><Wand2 size={12}/><span>Local-first · stays in this browser</span></div>
    </aside>

    {/* ── Main ── */}
    <div className="app-main">
      <header className="section-contextbar">
        <div className="context-identity"><span>{brandName}</span><strong title={activeLabel}>{activeLabel}</strong></div>
        <div className="context-tools">
          <span className="context-autosave-state"><i className={dirty?'is-dirty':''}/>{dirty?'UNSAVED':preferences.autosave?'LOCAL · AUTOSAVE':'LOCAL'}</span>
          {viewMode && <button type="button" onClick={()=>setViewMode(false)} className="ctx-btn active" title="Return to Edit mode" aria-label="Edit mode"><Pencil size={14}/><span>Edit</span></button>}
          {/* Search */}
          <label className="workspace-search">
            <Search size={14}/>
            <input ref={searchRef} aria-label="Search workspace" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search…"/>
            <kbd>Ctrl K</kbd>
          </label>
        </div>
      </header>

      <main className={`workspace-content ${viewMode?'is-view-mode':''}`}>
        <div className="print-document-title"><h1>{brandName}</h1><p>Workspace notes · Exported {new Date().toLocaleDateString()}</p></div>
        {query && <div className="search-summary" role="status">{matchedCount?`${matchedCount} result${matchedCount===1?'':'s'}`:`No results for "${search.trim()}"`}</div>}

        {/* Quick Note */}
        {(!query||matchesGlobalNote) && <section data-section-id="quick-note" className={`workspace-note border ${viewMode?'is-view':''}`}>
          <div className="mb-3 flex items-center gap-2 border-b pb-2.5">
            <FileText size={14} className="accent-text"/>
            {viewMode
              ? <span className="section-heading text-xs font-black tracking-[0.2em]">{globalNoteTitle}</span>
              : <input aria-label="Quick note title" value={globalNoteTitle} maxLength={120} onChange={e=>{setGlobalNoteTitle(e.target.value);markDirty();}} className="section-heading quick-note-title text-xs font-black tracking-[0.2em]" />
            }
            {query&&matchesGlobalNote&&<span className="match-chip">MATCH</span>}
          </div>
          {viewMode
            ? <div className="rich-editor-view" dangerouslySetInnerHTML={{ __html: sanitizeHtml(globalNote) }}/>
            : <RichEditor active={activeSectionId==='quick-note'} onActivate={()=>setActiveSectionId('quick-note')} value={globalNote} onChange={v=>{setGlobalNote(v);markDirty();}} placeholder="Capture your ideas, plans, and context…" minHeight={120} fontSize={preferences.fontSize}/>
          }
          {!viewMode && <div className="mt-1 text-[10px] font-medium text-slate-400">{textLength(globalNote)} characters</div>}
        </section>}

        {/* Sections */}
        {visibleBlocks.map((block, idx) => <Section
          key={block.id} block={block} viewMode={viewMode} onActivate={()=>setActiveSectionId(block.id)}
          canMoveUp={!query&&idx>0} canMoveDown={!query&&idx<visibleBlocks.length-1}
          onMoveUp={()=>moveBlock(block.id,-1)} onMoveDown={()=>moveBlock(block.id,1)}
          onUpdate={patch=>updateBlock(block.id,patch)} onDelete={()=>deleteBlock(block.id)} onDuplicate={()=>duplicateBlock(block.id)}
        >
          {block.type==='text'      && <RichEditor active={activeSectionId===block.id} onActivate={()=>setActiveSectionId(block.id)} value={block.content||''} onChange={v=>updateBlock(block.id,{content:v})} placeholder="Start writing…" fontSize={preferences.fontSize}/>}
          {block.type==='code'      && <CodeBlock      block={block} onUpdate={p=>updateBlock(block.id,p)} viewMode={viewMode} active={activeSectionId===block.id}/>}
          {block.type==='checklist' && <TaskList       block={block} onUpdate={p=>updateBlock(block.id,p)} viewMode={viewMode} active={activeSectionId===block.id}/>}
          {block.type==='color'     && <ColorPalette   block={block} onUpdate={p=>updateBlock(block.id,p)} viewMode={viewMode} active={activeSectionId===block.id}/>}
          {block.type==='font'      && <FontLibrary    block={block} onUpdate={p=>updateBlock(block.id,p)} viewMode={viewMode} active={activeSectionId===block.id} apiKey={preferences.googleFontsApiKey||''}/>}
          {block.type==='link'      && <LinkLibrary    block={block} onUpdate={p=>updateBlock(block.id,p)} viewMode={viewMode} active={activeSectionId===block.id}/>}
          {block.type==='table'     && <WorkspaceTable block={block} onUpdate={p=>updateBlock(block.id,p)} viewMode={viewMode} active={activeSectionId===block.id}/>}
          {block.type==='logo'      && <LogoBlock      block={block} onUpdate={p=>updateBlock(block.id,p)} viewMode={viewMode} active={activeSectionId===block.id}/>}
        </Section>)}
      </main>
    </div>
  </div>;
}

