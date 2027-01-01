// Copy: a section (the button beside an h2's or h3's link icon), the selection, or the whole file, as clean HTML that
// pastes well into any rich-text editor. Only plain elements go on the clipboard, with no style, class, id, or data-
// attributes and none of Visor's own decoration (link icons, Copy buttons, the code card's label, review marks, Find's
// tints, the front matter card), so the text takes the colors of wherever it is pasted instead of Visor's dark theme.
// Beside it goes the Markdown source as plain text (the selection's clean text for a selection).
import { invoke } from './bridge.js';
import { toast } from './dom.js';
import { esc } from './format.js';
import { current, docEl } from './reader.js';
import { shownText } from './review.js';

/** The elements kept, by tag, and what each becomes. Anything else is unwrapped (its content kept). */
const KEEP: Record<string, string> = {
  H1: 'h1', H2: 'h2', H3: 'h3', H4: 'h4', H5: 'h5', H6: 'h6', P: 'p', STRONG: 'strong', B: 'strong', EM: 'em', I: 'em',
  DEL: 'del', S: 'del', CODE: 'code', KBD: 'code', UL: 'ul', OL: 'ol', LI: 'li', BLOCKQUOTE: 'blockquote', TABLE: 'table',
  THEAD: 'thead', TBODY: 'tbody', TR: 'tr', TH: 'th', TD: 'td', HR: 'hr', BR: 'br',
};
/** Visor's own decoration and the review marks' struck words and removed blocks: left out with their content. */
const DROP = '.anchor, .copy-section, .code-head, .fm, del.w, .gone, .gone-tr, .box, .footnote-backref, button, svg, input, script, style, template, img:not([alt])';

const inner = (el: Node) => Array.from(el.childNodes).map(clean).join('');
const codeBlock = (pre: Element) => `<pre><code>${esc(shownText(pre).replace(/\n$/, ''))}</code></pre>`;

/** A GitHub alert: a blockquote that starts with its label in bold ("Note:", "Warning:"). */
function callout(el: Element): string {
  const label = (el.querySelector(':scope > .ct')?.textContent || 'Note').trim();
  const body = Array.from(el.childNodes)
    .filter((c) => !(c instanceof Element && c.classList.contains('ct')))
    .map(clean)
    .join('')
    .trim();
  const lead = `<strong>${esc(label)}:</strong>`;
  return body.startsWith('<p>') ? `<blockquote><p>${lead} ${body.slice(3)}</blockquote>` : `<blockquote><p>${lead}</p>${body}</blockquote>`;
}

/** One node of the page as clean HTML. */
export function clean(n: Node): string {
  if (n.nodeType === Node.TEXT_NODE) return esc(n.nodeValue ?? '');
  if (!(n instanceof Element)) return '';
  if (n.matches(DROP)) return '';
  const tag = n.tagName;
  if (n.classList.contains('code')) {
    const pre = n.querySelector('pre');
    return pre ? codeBlock(pre) : '';
  }
  if (tag === 'PRE') return codeBlock(n);
  if (n.classList.contains('callout')) return callout(n);
  if (tag === 'LI' && n.classList.contains('task')) {
    const text = n.querySelector(':scope > .tx');
    return `<li>${n.classList.contains('done') ? '[x]' : '[ ]'} ${inner(text ?? n).trim()}</li>`;
  }
  if (tag === 'A') {
    // A web link keeps its address; a link to a local file or a section of this one is just its text.
    const href = n.getAttribute('href') || '';
    return /^(https?:|mailto:)/i.test(href) ? `<a href="${esc(href)}">${inner(n)}</a>` : inner(n);
  }
  if (tag === 'IMG') return esc(n.getAttribute('alt') || '');
  if (tag === 'SUMMARY') return `<p><strong>${inner(n)}</strong></p>`;
  if (tag === 'SUP' && n.classList.contains('footnote-ref')) return `[${n.textContent?.trim() ?? ''}]`;
  const out = KEEP[tag];
  if (!out) return inner(n);
  if (out === 'hr' || out === 'br') return `<${out}>`;
  // The only attributes kept: a numbered list's start, and a table cell's span (so merged cells stay in place).
  let attrs = '';
  if (out === 'ol' && /^\d+$/.test(n.getAttribute('start') || '') && n.getAttribute('start') !== '1') attrs = ` start="${n.getAttribute('start')}"`;
  if (out === 'td' || out === 'th') {
    for (const a of ['colspan', 'rowspan']) {
      const v = n.getAttribute(a) || '';
      if (/^\d+$/.test(v) && v !== '1') attrs += ` ${a}="${v}"`;
    }
  }
  return `<${out}${attrs}>${inner(n)}</${out}>`;
}

const cleanAll = (nodes: Node[]) => nodes.map(clean).join('').trim();

// ---- The Markdown source beside it, sliced by the blocks' source lines (data-sourcepos="3:1-5:12").
function lineOf(el: Element | null, end = false): number | null {
  const m = el?.getAttribute('data-sourcepos')?.match(/^(\d+):\d+-(\d+):\d+/);
  return m ? Number(end ? m[2] : m[1]) : null;
}
async function sourceLines(): Promise<string[] | null> {
  const d = current();
  if (!d) return null;
  try {
    return (await invoke<string>('source_text', { path: d.path, version: d.version })).split(/\r?\n/);
  } catch {
    return null;
  }
}

/** A heading's section: what follows it, down to the next heading of the same or a higher level. */
function section(h: HTMLElement): { nodes: Node[]; next: HTMLElement | null } {
  const level = Number(h.tagName[1]);
  const nodes: Node[] = [];
  for (let n = h.nextSibling; n; n = n.nextSibling) {
    if (n instanceof HTMLElement && /^H[1-6]$/.test(n.tagName) && Number(n.tagName[1]) <= level) return { nodes, next: n };
    nodes.push(n);
  }
  return { nodes, next: null };
}

async function put(html: string, plain: string) {
  const item = new ClipboardItem({
    'text/html': new Blob([html], { type: 'text/html' }),
    'text/plain': new Blob([plain], { type: 'text/plain' }),
  });
  await navigator.clipboard.write([item]);
}

/** A heading's section, without the heading (often only a label for you), or with it (Shift). */
export async function copySection(h: HTMLElement, withHeading: boolean) {
  const { nodes, next } = section(h);
  const html = cleanAll(withHeading ? [h, ...nodes] : nodes);
  if (!html) return toast('Nothing under this heading to copy');
  const lines = await sourceLines();
  const from = withHeading ? lineOf(h) : (lineOf(h, true) ?? 0) + 1;
  const to = next ? (lineOf(next) ?? 0) - 1 : lines?.length ?? 0;
  const plain = lines && from && to >= from ? lines.slice(from - 1, to).join('\n').trim() : textOf(withHeading ? [h, ...nodes] : nodes);
  await write(html, plain, withHeading ? 'Copied the section, with its heading' : 'Copied the section');
}

/** Ctrl+Shift+C and the title bar's Copy button: the selection, if there is one on the page; else the whole
 *  file. */
export async function copySelectionOrFile() {
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.rangeCount && docEl.contains(sel.getRangeAt(0).commonAncestorContainer)) {
    const frag = sel.getRangeAt(0).cloneContents();
    const nodes = Array.from(frag.childNodes);
    const html = cleanAll(nodes);
    // The plain text from the clean copy too, so struck words and the code card's label stay out of it.
    if (html) return write(html, textOf(nodes), 'Copied the selection');
  }
  return copyFile();
}

/** The whole file (its front matter left out), when nothing on the page is selected. */
async function copyFile() {
  if (!current()) return toast('No file open');
  const nodes = Array.from(docEl.childNodes);
  const html = cleanAll(nodes);
  const lines = await sourceLines();
  const plain = lines ? lines.join('\n').trim() : textOf(nodes);
  await write(html, plain, 'Copied the whole file');
}

function textOf(nodes: Node[]): string {
  const box = document.createElement('div');
  // A line break after each block and a tab between table cells, so the text keeps its shape.
  box.innerHTML = cleanAll(nodes)
    .replace(/<\/(p|h[1-6]|li|tr|pre|blockquote)>/g, '$&\n')
    .replace(/<\/t[dh]>/g, '$&\t')
    .replace(/<br>/g, '\n');
  return (box.textContent || '').replace(/\t\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function write(html: string, plain: string, done: string) {
  try {
    await put(html, plain);
    toast(done);
  } catch (err) {
    toast(`Could not copy: ${err instanceof Error ? err.message : String(err)}`);
  }
}
