// Words for the page: escaping, paths, ages, and reading time.

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
export function samePath(a: string, b: string) {
  return a.toLowerCase() === b.toLowerCase();
}
export function baseName(path: string) {
  return path.split(/[\\/]/).pop() || path;
}

export function ago(ms: number): string {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = new Date(ms);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
/** A short age for lists: "now", "12 min", "3 h", "Yesterday", "Mon", "Nov 30". */
export function shortAge(ms: number | null | undefined): string {
  if (!ms) return '';
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  const then = new Date(ms);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (then >= today) return `${Math.floor(s / 3600)} h`;
  const days = Math.ceil((today.getTime() - then.getTime()) / 86_400_000);
  if (days <= 1) return 'Yesterday';
  if (days < 7) return then.toLocaleDateString(undefined, { weekday: 'short' });
  return then.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** How long a text takes to read, in minutes, at 230 words a minute. */
export function minutes(words: number) {
  return Math.max(1, Math.round(words / 230));
}
