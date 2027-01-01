// The page's own elements, its icons, and the toast.

// Found once while the document is still empty: a heading in a file gets an id from its text,
// so a heading named "Live" or "Outline" would otherwise be found instead of the status chip or the side panel.
const own = new Map<string, HTMLElement>();
document.querySelectorAll<HTMLElement>('[id]').forEach((e) => {
  if (!own.has(e.id)) own.set(e.id, e);
});
export const $ = <E extends HTMLElement = HTMLElement>(id: string) => (own.get(id) ?? document.getElementById(id)) as E;

/** An element of the shown document by its id (never one of the page's own). */
export function inDoc(id: string): HTMLElement | null {
  return $('doc').querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`);
}

export function svg(id: string, cls = 'i') {
  return `<svg class="${cls}"><use href="#${id}"/></svg>`;
}

let toastTimer = 0;
export function toast(text: string) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), 2600);
}
