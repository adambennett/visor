// The keys, wherever the focus is (keys.ts draws the map of them; typing.ts has the ones for the text being edited).
import { copySelectionOrFile } from './copy.js';
import { $, toast } from './dom.js';
import { editing, finishEdit, saveNow, toggleEdit } from './edit.js';
import { closeFind, findOpen, openFind, step } from './find.js';
import { closeKeys, keysOpen, openKeys } from './keys.js';
import { closeQuick, openQuick, quickOpen } from './quickopen.js';
import { activate, closeTab, current, cycle, goBack, pickAndOpen, reload, reopenClosed } from './reader.js';
import { closeSettings, openSettings, settingsOpen } from './settings.js';
import { nextMisspelling, toggleSpell } from './spell.js';
import { state, tabs } from './tabs.js';
import { change, cycleWidth, toggleFocus, toggleRail, zoom } from './view.js';

export function onKey(e: KeyboardEvent) {
  const k = e.key.toLowerCase();
  const typing = (e.target as HTMLElement).tagName === 'INPUT';
  const handled = () => e.preventDefault();
  // Quick open is up but its box lost the cursor (a click on its frame): Esc closes it, and no other key acts behind
  // it.
  if (quickOpen()) {
    handled();
    if (e.key === 'Escape') closeQuick();
    else ($('qo-in') as HTMLInputElement).focus();
    return;
  }
  // Settings is up: Esc and Ctrl+, close it; the reading keys (text size, width) still work behind it.
  if (settingsOpen()) {
    if (e.key === 'Escape' || (e.ctrlKey && e.key === ',')) { handled(); closeSettings(); return; }
    const reading = (e.ctrlKey && (['=', '+', '-', '0', '/'].includes(k) || (e.shiftKey && k === 'w'))) || e.key === 'F1';
    if (!reading) {
      // Nothing acts on the page behind it, and the browser's own keys (reload, print, save) do nothing; plain keys
      // (Tab, Space, the arrows on the slider) keep working in the dialog.
      if (e.ctrlKey || (e.altKey && /^Arrow(Left|Right)$/.test(e.key)) || (!e.altKey && /^F\d+$/.test(e.key))) handled();
      return;
    }
  }
  // The keyboard map is up: Esc, Ctrl+/, and F1 close it; nothing else acts behind it.
  if (keysOpen()) {
    handled();
    if (e.key === 'Escape' || e.key === 'F1' || (e.ctrlKey && e.key === '/')) closeKeys();
    return;
  }
  if ((e.ctrlKey && e.key === '/') || e.key === 'F1') { handled(); closeSettings(); openKeys(); return; }
  if (e.ctrlKey && e.key === ',') { handled(); openSettings(); return; }
  // Visor has no print: its key stays quiet rather than reach the browser's own.
  if (e.ctrlKey && e.shiftKey && k === 'p') { handled(); return; }
  if (e.ctrlKey && e.shiftKey && k === 'c') { handled(); if (current()) copySelectionOrFile(); return; }
  if (e.ctrlKey && e.shiftKey && k === 'w') { handled(); cycleWidth(); return; }
  if (e.ctrlKey && e.key === 'Tab') { handled(); cycle(e.shiftKey ? -1 : 1); }
  else if (e.ctrlKey && e.key === 'PageDown') { handled(); cycle(1); }
  else if (e.ctrlKey && e.key === 'PageUp') { handled(); cycle(-1); }
  else if (e.ctrlKey && e.shiftKey && k === 't') { handled(); reopenClosed(); }
  else if (e.ctrlKey && (k === 'o' || k === 't')) { handled(); pickAndOpen(); }
  else if (e.ctrlKey && (k === 'w' || e.key === 'F4')) { handled(); closeTab(state.active); }
  else if (e.ctrlKey && !e.shiftKey && /^[1-9]$/.test(e.key)) {
    handled();
    const t = e.key === '9' ? tabs[tabs.length - 1] : tabs[Number(e.key) - 1];
    if (t) activate(t);
  }
  else if (e.ctrlKey && k === 'b') { handled(); toggleRail(); }
  else if (e.ctrlKey && k === 'e') { handled(); if (current()) toggleEdit(); else toast('No file open'); }
  else if (e.ctrlKey && (k === '=' || k === '+')) { handled(); zoom(10); }
  else if (e.ctrlKey && k === '-') { handled(); zoom(-10); }
  else if (e.ctrlKey && k === '0') { handled(); zoom(0); }
  else if (e.key === 'F5' || (e.ctrlKey && k === 'r')) { handled(); reload(false); }
  else if (e.key === 'F11') { handled(); toggleFocus(); }
  else if (e.key === 'F8') { handled(); change(e.shiftKey ? -1 : 1); }
  else if (e.key === 'F7') { handled(); if (current()) nextMisspelling(e.shiftKey ? -1 : 1); }
  // Ctrl+Alt+S: spell check on or off (by the key's place, as the editor's Ctrl+Alt keys are; AltGr types characters).
  else if (e.ctrlKey && e.altKey && !e.shiftKey && e.code === 'KeyS' && !e.getModifierState('AltGraph')) { handled(); toggleSpell(); }
  else if (e.altKey && e.key === 'ArrowLeft') { handled(); goBack(-1); }
  else if (e.altKey && e.key === 'ArrowRight') { handled(); goBack(1); }
  else if (e.ctrlKey && !e.shiftKey && k === 'p') { handled(); openQuick(); }
  else if (e.ctrlKey && !e.shiftKey && k === 'f') { handled(); if (current()) openFind(); }
  else if (e.key === 'F3' || (e.ctrlKey && k === 'g')) { handled(); if (current()) step(e.shiftKey ? -1 : 1); }
  // Ctrl+S saves an edit; the browser's own Ctrl+U and Ctrl+S (view source, save the page) do nothing here.
  else if (e.ctrlKey && (k === 'u' || k === 's')) { handled(); if (k === 's' && editing()) saveNow(); }
  else if (e.key === 'Escape' && !typing) {
    if (findOpen()) closeFind();
    else if (editing()) finishEdit();
    else toggleFocus(false);
  }
}
