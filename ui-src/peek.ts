// Link previews: resting the pointer on a link to another Markdown file shows a card with its title, where it is, its
// first lines, its sections (each opens the file there), and whether it changed since you last read it. The card stays
// while the pointer moves onto it, and goes on a scroll, a key, or a click.
import { invoke, type LinkTarget } from './bridge.js';
import { $, svg } from './dom.js';
import { ago, esc } from './format.js';
import { current, openFile } from './reader.js';
import { type MarkKind } from './review.js';
import { tileFor } from './tabs.js';

interface Look {
  path: string;
  name: string;
  folders: string[];
  modified: number | null;
  mark: MarkKind | null;
  read: boolean;
  title: string | null;
  summary: string | null;
  sections: { text: string; id: string }[];
}

const app = $('app');
const docEl = $('doc');
const card = $('lcard');
/** The pointer must rest this long on a link before the card shows. */
const DELAY = 380;

let link: HTMLAnchorElement | null = null;
let showTimer = 0;
let hideTimer = 0;
let token = 0;

/** A link that may point to another Markdown file: not a web link, not an anchor in this file, not Visor's own. */
function candidate(a: HTMLAnchorElement): boolean {
  const href = a.getAttribute('href') || '';
  return !!href && !href.startsWith('#') && !a.classList.contains('anchor') && !a.classList.contains('footnote-backref') && !/^[a-z][a-z0-9+.-]*:(?!\\|\/[^/])/i.test(href.replace(/^file:/i, ''));
}

export function hidePeek() {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  token++;
  link?.classList.remove('hover');
  link = null;
  app.classList.remove('s-link');
}

function hideSoon() {
  clearTimeout(hideTimer);
  hideTimer = window.setTimeout(hidePeek, 220);
}

async function show(a: HTMLAnchorElement) {
  const d = current();
  if (!d || !a.isConnected) return;
  const ask = ++token;
  const href = a.getAttribute('href') || '';
  let target: LinkTarget;
  try {
    target = await invoke<LinkTarget>('resolve_link', { from: d.path, href });
  } catch {
    return;
  }
  if (ask !== token || link !== a) return;
  if (target.kind === 'missing') return draw(a, null, target.path);
  if (target.kind !== 'doc') return;
  try {
    const look = await invoke<Look>('peek', { path: target.path });
    if (ask !== token || link !== a) return;
    draw(a, look, target.path, target.fragment);
  } catch {
    if (ask === token && link === a) draw(a, null, target.path);
  }
}

function draw(a: HTMLAnchorElement, look: Look | null, path: string, fragment?: string | null) {
  card.classList.toggle('missing', !look);
  card.dataset.path = path;
  if (!look) {
    card.innerHTML = `<div class="lc-head"><span class="ftile big red">${svg('i-alert')}</span><div><div class="t">No such file</div><div class="p">${esc(path)}</div></div></div>`;
  } else {
    const where = [...look.folders.slice(-1), look.name].join(' › ');
    const state = look.mark
      ? `<span class="chg ${look.mark}"><i></i>Changed ${look.modified ? ago(look.modified) : ''}</span>`
      : `<span class="age">${!look.read ? 'Not read in Visor yet' : look.modified ? `Saved ${ago(look.modified)}` : ''}</span>`;
    const secs = look.sections.length
      ? `<div class="lc-secs">${look.sections.map((s) => `<button type="button" data-id="${esc(s.id)}" data-tip="Open it at this section"${s.id === fragment ? ' class="on"' : ''}>${esc(s.text)}</button>`).join('')}</div>`
      : '';
    card.innerHTML =
      `<div class="lc-head"><span class="ftile big ${tileFor(look.path)}">${svg('i-file')}</span><div><div class="t">${esc(look.title || look.name)}</div><div class="p" data-tip="${esc(look.path)}">${esc(where)}</div></div>${state}</div>` +
      (look.summary ? `<div class="lc-body">${esc(look.summary)}</div>` : '<div class="lc-body"></div>') +
      secs +
      '<div class="lc-foot"><span><b>Click</b> open here</span><span><b>Ctrl+click</b> new tab</span><span><b>Ctrl+Shift+click</b> in front</span></div>';
  }
  a.classList.add('hover');
  app.classList.add('s-link');
  place(a);
}

/** Under the link, its arrow at the link's start; above it when there is no room below. */
function place(a: HTMLAnchorElement) {
  const r = Array.from(a.getClientRects())[0] ?? a.getBoundingClientRect();
  const w = card.offsetWidth;
  const h = card.offsetHeight;
  const left = Math.max(8, Math.min(r.left - 24, window.innerWidth - w - 8));
  const below = r.bottom + 10 + h <= window.innerHeight - 8;
  card.classList.toggle('above', !below);
  card.style.left = `${left}px`;
  card.style.top = `${below ? r.bottom + 10 : Math.max(8, r.top - 10 - h)}px`;
  card.style.setProperty('--ax', `${Math.max(14, Math.min(w - 26, r.left + Math.min(r.width / 2, 30) - left - 6))}px`);
}

export function wirePeek() {
  docEl.addEventListener('mouseover', (e) => {
    const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[href]');
    if (!a || !candidate(a)) return;
    clearTimeout(hideTimer);
    if (a === link) return;
    hidePeek();
    link = a;
    showTimer = window.setTimeout(() => show(a), DELAY);
  });
  docEl.addEventListener('mouseout', (e) => {
    const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[href]');
    if (!a || a !== link || a.contains(e.relatedTarget as Node)) return;
    clearTimeout(showTimer);
    if (app.classList.contains('s-link')) hideSoon();
    else hidePeek();
  });
  card.addEventListener('mouseenter', () => clearTimeout(hideTimer));
  card.addEventListener('mouseleave', hideSoon);
  card.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button[data-id]');
    const path = card.dataset.path;
    if (!path || card.classList.contains('missing')) return;
    hidePeek();
    openFile(path, e.ctrlKey ? (e.shiftKey ? 'front' : 'background') : 'here', b?.dataset.id ?? null);
  });
  $('scroller').addEventListener('scroll', hidePeek, { passive: true });
  docEl.addEventListener('mousedown', hidePeek);
  document.addEventListener('keydown', (e) => {
    if (!['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) hidePeek();
  });
  window.addEventListener('blur', hidePeek);
}
