// The bridge to the app (Tauri's global, app.withGlobalTauri): its commands, its events, its window, and the shapes it
// sends.
import { type Review } from './review.js';

export interface Doc {
  path: string;
  name: string;
  dir: string;
  folders: string[];
  html: string;
  title: string | null;
  words: number;
  frontMatter: [string, string][];
  modified: number | null;
  bytes: number;
  crlf: boolean;
  /** What changed since the copy last read (review.ts), and when that copy was read. */
  review: Review | null;
  readAt: number | null;
  /** Names this text, so "Mark as read" keeps exactly the version on the page. */
  version: string;
}

export interface LinkTarget { kind: 'doc' | 'file' | 'folder' | 'missing'; path: string; fragment: string | null }

interface Tauri {
  core: { invoke<R>(cmd: string, args?: Record<string, unknown>): Promise<R> };
  event: { listen<P>(event: string, handler: (e: { payload: P }) => void): Promise<() => void> };
  window: { getCurrentWindow(): AppWindow };
  app: { getVersion(): Promise<string> };
}
interface AppWindow {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  isMaximized(): Promise<boolean>;
  setTitle(title: string): Promise<void>;
  hide(): Promise<void>;
  close(): Promise<void>;
  onCloseRequested(handler: (e: { preventDefault(): void }) => void | Promise<void>): Promise<() => void>;
}
declare global {
  interface Window { __TAURI__: Tauri }
}

export const invoke = <R>(cmd: string, args?: Record<string, unknown>): Promise<R> => window.__TAURI__.core.invoke<R>(cmd, args);
export const listen = <P>(event: string, handler: (e: { payload: P }) => void) => window.__TAURI__.event.listen<P>(event, handler);
export const appVersion = () => window.__TAURI__.app.getVersion();
export const appWindow = window.__TAURI__.window.getCurrentWindow();
