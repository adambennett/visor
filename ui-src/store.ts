// What Visor remembers: settings, recent files, pinned folders, and places per file, as JSON in %LOCALAPPDATA%\Visor
// (src-tauri/src/store.rs). Read once before the page starts (a top-level await, so every module sees them), held here,
// and written back soon after each change.
import { invoke } from './bridge.js';

type Name = 'settings' | 'recent' | 'pins' | 'places';
/** How long a change waits before it is written, in milliseconds: settings at once, places after a pause in scrolling. */
const WAIT: Record<Name, number> = { settings: 0, recent: 300, pins: 0, places: 1500 };
const held: Partial<Record<Name, unknown>> = await invoke<Partial<Record<Name, unknown>>>('load_store').catch(() => ({}));
const timers = new Map<Name, number>();

async function write(name: Name) {
  clearTimeout(timers.get(name));
  timers.delete(name);
  try {
    await invoke('save_store', { name, value: held[name] });
  } catch {
    // Tried again with the next change, or when the window closes.
    timers.set(name, 0);
  }
}

/** Writes every change not written yet, now (before the window closes). */
export async function flushStore() {
  await Promise.all([...timers.keys()].map(write));
}

export function readStore<V>(name: Name, fallback: V): V {
  return name in held ? (structuredClone(held[name]) as V) : fallback;
}

/** Keeps a value; its file is written soon after. */
export function writeStore(name: Name, value: unknown) {
  held[name] = structuredClone(value);
  clearTimeout(timers.get(name));
  timers.set(name, window.setTimeout(() => void write(name), WAIT[name]));
}
