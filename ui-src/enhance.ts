// Turns comrak's plain HTML into Visor's pieces: code cards, table frames, callouts, task boxes, anchors, and
// the front matter card.
import { svg } from './dom.js';
import { esc } from './format.js';

export function frontMatterCard(pairs: [string, string][]): string {
  if (!pairs.length) return '';
  const rows = pairs
    .map(([k, v]) => {
      const short = v.length > 0 && v.length <= 24 && !/\s/.test(v);
      return `<dt>${esc(k)}</dt><dd>${short ? `<span class="pill">${esc(v)}</span>` : esc(v)}</dd>`;
    })
    .join('');
  return `<div class="fm"><div class="fm-head">Front matter${svg('i-info')}</div><dl>${rows}</dl></div>`;
}

const ALERTS: Record<string, [string, string, string]> = {
  note: ['', '', 'i-info'],
  tip: ['tip', 'green', 'i-bulb'],
  important: ['imp', 'violet', 'i-star'],
  warning: ['warn', 'amber', 'i-alert'],
  caution: ['bad', 'red', 'i-alert'],
};

export function enhance(docEl: HTMLElement) {
  docEl.querySelectorAll<HTMLElement>('h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]').forEach((h) => {
    const a = h.querySelector<HTMLAnchorElement>('a.anchor');
    if (a) {
      a.innerHTML = svg('i-link');
      a.dataset.tip = 'Copy a link to this section';
      a.setAttribute('aria-label', 'Copy a link to this section');
      h.prepend(a);
    }
    // Copy, beside the link icon: the section under the heading, without the heading (Shift+click: with it).
    if (h.tagName === 'H2' || h.tagName === 'H3') {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'copy-section';
      b.dataset.tip = 'Copy this section, without its heading (Shift+click: with it)';
      b.setAttribute('aria-label', 'Copy this section');
      b.innerHTML = svg('i-clip');
      h.prepend(b);
    }
  });
  docEl.querySelectorAll('table').forEach((t) => {
    const frame = document.createElement('div');
    frame.className = 'table';
    t.replaceWith(frame);
    frame.append(t);
  });
  docEl.querySelectorAll('pre').forEach((pre) => {
    const code = pre.querySelector('code');
    const lang = (code?.className.match(/language-([\w#+.-]+)/) || [])[1] || '';
    const card = document.createElement('div');
    card.className = 'code';
    // The words after the language in the fence (```json settings.json) are the file it shows.
    const meta = code?.dataset.meta?.trim();
    card.innerHTML = `<div class="code-head">${lang ? `<span class="lang">${esc(lang)}</span>` : '<span class="lang">Text</span>'}${meta ? `<span class="fn">${esc(meta)}</span>` : ''}<button class="cp" type="button">${svg('i-copy')}Copy</button></div>`;
    pre.replaceWith(card);
    card.append(pre);
  });
  docEl.querySelectorAll<HTMLElement>('.markdown-alert').forEach((box) => {
    const kind = (box.className.match(/markdown-alert-(\w+)/) || [])[1] || 'note';
    const [variant, tile, icon] = ALERTS[kind] || ALERTS.note;
    const title = box.querySelector('.markdown-alert-title');
    box.className = `callout ${variant}`.trim();
    const head = document.createElement('div');
    head.className = 'ct';
    head.innerHTML = `<span class="ftile ${tile}">${svg(icon)}</span>${esc(title?.textContent || kind)}`;
    if (title) title.replaceWith(head);
    else box.prepend(head);
  });
  docEl.querySelectorAll<HTMLLIElement>('li.task-list-item').forEach((li) => {
    const box = li.querySelector<HTMLInputElement>(':scope > input[type="checkbox"]');
    li.classList.add('task');
    const done = !!box?.checked;
    li.classList.toggle('done', done);
    const mark = document.createElement('span');
    mark.className = `box${done ? ' on' : ''}`;
    if (done) mark.innerHTML = svg('i-check');
    box?.remove();
    const text = document.createElement('div');
    text.className = 'tx';
    while (li.firstChild) text.append(li.firstChild);
    li.append(mark, text);
  });
  docEl.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => {
    const href = a.getAttribute('href') || '';
    if (/^(https?:|mailto:)/i.test(href)) {
      a.classList.add('ext');
      a.dataset.tip = href;
    }
  });
}

/** An image that cannot be loaded (a wrong path, a file not there yet) shows as a dashed box with its alt text and
 * address, instead of the browser's broken-image icon. */
export function markMissingImages(root: HTMLElement) {
  const swap = (img: HTMLImageElement) => {
    if (!img.isConnected || img.dataset.missing) return;
    img.dataset.missing = '1';
    const box = document.createElement('span');
    box.className = 'img-missing';
    const src = decodeURIComponent(img.getAttribute('src') || '').replace(/^http:\/\/vfile\.localhost\//, '');
    box.innerHTML = `${svg('i-alert')}<span><b>${esc(img.alt || 'Image')}</b> could not be shown<small>${esc(src)}</small></span>`;
    // Editing writes the image back from these (edit.ts).
    box.dataset.alt = img.alt;
    box.dataset.src = img.getAttribute('src') || '';
    if (img.dataset.md) box.dataset.md = img.dataset.md;
    img.replaceWith(box);
  };
  root.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
    if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) swap(img);
    else img.addEventListener('error', () => swap(img), { once: true });
  });
}
