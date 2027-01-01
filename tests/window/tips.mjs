// Visor's own tooltips (ui-src/tooltip.ts) in place of the browser's. The files sit in a folder with a long name, so a
// tab's tip is a long path.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appHas, cdp, check, doc, finish, js, key, mouse, open, quit, sleep, waitFor } from './harness.mjs';

const dir = doc('a-folder-with-a-rather-long-name-so-the-path-in-a-tip-wraps');
mkdirSync(dir, { recursive: true });
const body = ['# Tips', '', 'A [titled link](two.md "A titled link") and a [web link](https://example.com/page).', '',
  'Raw HTML with a title: **<abbr title="Pull request">PR</abbr>** stays as written when editing starts and ends.', '',
  ...Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of text, long enough that the page scrolls.\n`)].join('\n');
writeFileSync(join(dir, 'one.md'), body);
writeFileSync(join(dir, 'two.md'), '# Two\n\nThe second tab.\n');
const main = await open(join(dir, 'two.md'), join(dir, 'one.md'));
await sleep(500);

const TITLED = `(() => document.querySelectorAll('[title]').length + [...document.querySelectorAll('title')].filter((t) => t.namespaceURI === 'http://www.w3.org/2000/svg').length)()`;
check((await js(TITLED)) === 0, 'no element has a title attribute (or an SVG title) at load', String(await js(TITLED)));
const link = await js(`(() => { const a = [...document.querySelectorAll('#doc a')].find((x) => x.textContent === 'titled link'); return a && { title: a.getAttribute('title'), tip: a.dataset.tip, md: a.dataset.mdTitle }; })()`);
check(link && link.title === null && link.tip === 'A titled link' && link.md === 'A titled link', "a link's title in the file becomes its tip (and is kept for the editor)", JSON.stringify(link));
const abbr = await js(`(() => { const a = document.querySelector('#doc abbr'); return a && { title: a.getAttribute('title'), tip: a.dataset.tip, desc: a.getAttribute('aria-description') }; })()`);
check(abbr && abbr.title === null && abbr.tip === 'Pull request' && abbr.desc === 'Pull request', "raw HTML's title in the file becomes a tip, and the element's description", JSON.stringify(abbr));
// Made at run time: a title, and an SVG <title>, are moved the moment they appear.
await js(`document.body.insertAdjacentHTML('beforeend', '<button id="late-late" title="Made later">late</button><svg id="late-svg" width="20" height="20"><title>Drawn later</title><rect width="20" height="20"/></svg>')`);
await sleep(100);
const late = await js(`(() => ({ t: document.getElementById('late-late').getAttribute('title'), tip: document.getElementById('late-late').dataset.tip, desc: document.getElementById('late-late').getAttribute('aria-description'), svg: document.getElementById('late-svg').dataset.tip, kids: document.getElementById('late-svg').querySelectorAll('title').length }))()`);
await js(`document.getElementById('late-late').remove(); document.getElementById('late-svg').remove()`);
check(late.t === null && late.tip === 'Made later' && late.desc === 'Made later' && late.svg === 'Drawn later' && late.kids === 0, 'a title or SVG title added later is moved into data-tip at once', JSON.stringify(late));
const aria = await js(`({ find: document.getElementById('b-find').getAttribute('aria-label'), edit: document.getElementById('b-edit').getAttribute('aria-description'), copy: document.getElementById('b-copy').getAttribute('aria-label') })`);
check(aria.find === 'Find in this file (Ctrl+F)' && aria.edit === 'Edit this file here (Ctrl+E)' && aria.copy === 'Copy', 'an icon button keeps its tip as its name, a button with words as its description', JSON.stringify(aria));

// The tip's state: shown, its words (without the zero-width spaces a path breaks at), and where it is.
const TIP = `(() => { const b = document.getElementById('vtip'); if (!b) return { on: false }; const r = b.getBoundingClientRect(); const cs = getComputedStyle(b);
  return { on: b.classList.contains('on'), text: b.textContent.replace(/\\u200b/g, ''), l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, W: innerWidth, H: innerHeight, bg: cs.backgroundColor, radius: cs.borderRadius, size: cs.fontSize }; })()`;
const tip = () => js(TIP);
const rectOf = (sel) => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, x: r.left + r.width / 2, y: r.top + r.height / 2, tip: e.closest('[data-tip]')?.dataset.tip ?? null }; })()`);
const move = (x, y) => cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
// A place with no tip under it (the middle of the page, past the text's end of line), so the next hover is a fresh one.
const away = async () => {
  const p = await js(`(() => { for (const [x, y] of [[innerWidth - 60, innerHeight / 2], [innerWidth / 2, innerHeight / 2 + 37], [innerWidth - 120, 300]]) { const e = document.elementFromPoint(x, y); if (e && !e.closest('[data-tip]')) return { x, y }; } return { x: innerWidth - 60, y: innerHeight / 2 + 11 }; })()`);
  await move(p.x, p.y);
  await sleep(700);
};
const hoverTip = async (sel, wait = 650) => {
  const r = await rectOf(sel);
  if (!r) throw new Error(`no ${sel}`);
  await move(r.x, r.y);
  await sleep(wait);
  return { el: r, tip: await tip() };
};
const overlaps = (a, e) => a.l < e.r && a.r > e.l && a.t < e.b && a.b > e.t;
const inside = (a) => a.l >= 7.5 && a.t >= 7.5 && a.r <= a.W - 7.5 && a.b <= a.H - 7.5;

// The title bar: the tip waits a moment, then shows the button's words below it, in its card.
await away();
const button = await rectOf('#b-copy');
await move(button.x, button.y);
await sleep(120);
const early = await tip();
await sleep(550);
const first = await tip();
check(!early.on && first.on && first.text === 'Copy the selection, or the whole file (Ctrl+Shift+C)', 'hovering a title bar button shows the custom tip with its words, after a short wait', `${early.on} then ${JSON.stringify(first.text)}`);
check(first.bg === 'rgb(12, 22, 40)' && first.radius === '6px' && first.size === '12.5px' && first.t >= button.b && !overlaps(first, button) && inside(first), "the tip is a navy, rounded card, below the button, inside the window", JSON.stringify(first));
// The next button along the row shows at once.
const fr = await rectOf('#b-width');
await move(fr.x, fr.y);
await sleep(90);
const next = await tip();
check(next.on && next.text === fr.tip, 'moving on to the next button shows its tip at once', JSON.stringify(next.text));
// It goes when the pointer leaves.
await away();
check(!(await tip()).on, 'the tip goes when the pointer leaves');

// A tab: its full path, wrapped at a sensible width.
const tabT = await hoverTip('#tabs .tab:nth-child(1)');
check(tabT.tip.on && tabT.tip.text === join(dir, 'two.md') && tabT.tip.w <= 321 && tabT.tip.w > 200 && tabT.tip.h > 48 && !overlaps(tabT.tip, tabT.el) && inside(tabT.tip), "hovering a tab shows its full path, wrapped", `${tabT.tip.text} ${Math.round(tabT.tip.w)}x${Math.round(tabT.tip.h)}`);
await away();

// The right edge: the window's Close button. The tip moves in to stay inside, and does not cover the button.
const cl = await hoverTip('#b-close');
check(cl.tip.on && cl.tip.text === 'Close' && inside(cl.tip) && !overlaps(cl.tip, cl.el) && cl.tip.r <= cl.tip.W - 7.5, 'near the right edge the tip stays inside the window', JSON.stringify(cl.tip));
await away();

// The status bar (open while the pointer is on it): its tips open above it, inside the window.
const sbX = await js(`Math.round(document.getElementById('crumbs').getBoundingClientRect().right + 60)`);
await move(sbX, (await js('innerHeight')) - 4);
await sleep(700);
const zm = await hoverTip('#st-zoom');
check(zm.tip.on && zm.tip.text === 'Text size: Ctrl+ and Ctrl- (Ctrl+0 resets)', 'hovering a status bar item shows its tip', JSON.stringify(zm.tip.text));
check(zm.tip.b <= zm.el.t && inside(zm.tip) && !overlaps(zm.tip, zm.el), 'near the bottom edge the tip flips above the item, inside the window', JSON.stringify(zm.tip));
await away();

// Mouse down takes it away (a press on the open tab, which does nothing).
const md = await hoverTip('#tabs .tab.on');
await mouse('mousePressed', md.el.x, md.el.y, { button: 'left', buttons: 1, clickCount: 1 });
await sleep(60);
const pressed = await tip();
await mouse('mouseReleased', md.el.x, md.el.y, { button: 'left', buttons: 0, clickCount: 1 });
await sleep(500);
check(md.tip.on && !pressed.on && !(await tip()).on, 'a mouse down hides the tip (and it stays hidden on that element)', `${md.tip.on} ${pressed.on}`);
await away();

// A scroll takes it away: the wheel over the web link in the page.
await js(`document.getElementById('scroller').scrollTop = 0`);
const wl = await hoverTip('#doc a.ext');
await mouse('mouseWheel', wl.el.x, wl.el.y, { deltaX: 0, deltaY: 240 });
await sleep(120);
const scrolled = await tip();
check(wl.tip.on && wl.tip.text === 'https://example.com/page' && !scrolled.on, "a web link's tip is its address, and a scroll hides it", `${JSON.stringify(wl.tip.text)} ${scrolled.on}`);
await js(`document.getElementById('scroller').scrollTop = 0`);
await away();

// A key takes it away.
await hoverTip('#b-find');
await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, modifiers: 8 });
await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 });
await sleep(80);
check(!(await tip()).on, 'a key press hides the tip');
await away();

// A menu opening takes it away; a menu item's tip opens beside the menu.
// (The page's own click, with no mouse down or key that would hide it first.)
const mo = await hoverTip('#b-more');
await js(`document.getElementById('b-more').click()`);
const menuUp = await waitFor(() => js(`!!document.getElementById('menu')`), 3000);
check(mo.tip.on && mo.tip.text === 'More' && menuUp && !(await tip()).on, 'opening a menu hides the tip', mo.tip.text);
await key('Escape');
const tr = await rectOf('#tabs .tab.on');
await mouse('mouseMoved', tr.x, tr.y);
await mouse('mousePressed', tr.x, tr.y, { button: 'right', buttons: 2, clickCount: 1 });
await mouse('mouseReleased', tr.x, tr.y, { button: 'right', buttons: 0, clickCount: 1 });
await sleep(500);
const ren = await hoverTip('#ctx-menu .vm-item[data-id="rename"]');
const menuBox = await rectOf('#ctx-menu');
check(ren.tip.on && ren.tip.text === 'Renames the file on disk' && (ren.tip.l >= menuBox.r || ren.tip.r <= menuBox.l) && inside(ren.tip), "a menu item's tip opens beside the menu", JSON.stringify({ tip: ren.tip, menu: menuBox }));
await key('Escape');
await away();

// Keyboard focus: Tab onto a button shows its tip.
await js(`document.getElementById('b-rail').focus()`);
let focusedTip = null;
for (let i = 0; i < 8 && !focusedTip; i++) {
  await key('Tab');
  focusedTip = await js(`document.activeElement?.closest('[data-tip]')?.dataset.tip ?? null`);
}
await sleep(500);
const ft = await tip();
check(focusedTip && ft.on && ft.text === focusedTip, 'Tab onto a button shows its tip', `${focusedTip} / ${ft.text}`);
await key('Escape');
await away();

// The editing toolbar: Ctrl+E, then a button's tip with its keys.
await key('e', { ctrl: true });
await waitFor(() => appHas('s-editing'), 5000);
await away();
const bold = await hoverTip('[data-tb="bold"]');
check(bold.tip.on && bold.tip.text === 'Bold (Ctrl+B)' && !overlaps(bold.tip, bold.el) && inside(bold.tip), 'hovering a toolbar button shows its tip', JSON.stringify(bold.tip.text));
await away();
await key('Escape');
await waitFor(async () => !(await appHas('s-editing')), 5000);

// Settings: a row's segment.
await key(',', { ctrl: true });
await sleep(700);
const quietClose = await js(`({ act: document.activeElement?.id, tip: document.getElementById('vtip')?.classList.contains('on') ?? false })`);
check(quietClose.act === 'set-close' && !quietClose.tip, 'Settings opened by its key focuses its Close button without a tip', JSON.stringify(quietClose));
const sys = await hoverTip('#settings .seg[data-pref="theme"] button[data-v="system"]');
check(sys.tip.on && sys.tip.text === 'Follows Windows: dark is Navy, light is Paper' && inside(sys.tip), 'a Settings row shows its tip', JSON.stringify(sys.tip.text));
await key('Escape');
await away();

// After all that hovering: still no title anywhere, and the file on disk is as it was.
check((await js(TITLED)) === 0, 'no element has a title attribute after the hovering', String(await js(TITLED)));
check(readFileSync(join(dir, 'one.md'), 'utf8') === body, 'the scratch file is unchanged after editing started and ended with no typing (titles in it included)');
check(await quit(main), 'Visor quits');
finish();
