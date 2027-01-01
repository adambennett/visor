// The keyboard map: every key Visor knows, in one dialog (Ctrl+/, F1, or the ... menu's Keyboard shortcuts). Built
// from this list, so it is the one place the keys are written down for the page.
import { $ } from './dom.js';
import { esc } from './format.js';
import { prefs } from './prefs.js';
import { focusQuietly } from './tooltip.js';

const app = $('app');
export const keysOpen = () => app.classList.contains('s-keys');

type Row = [keys: string[], what: string];
type Group = { title: string; tile: string; icon: string; rows: Row[] };

function groups(): Group[] {
  // Settings, "A link to a .md file opens": New tab swaps what a click and a Ctrl+click do.
  const tabFirst = prefs.linkOpens === 'tab';
  return [
    {
      title: 'Files and tabs', tile: '', icon: 'i-file',
      rows: [
        [['Ctrl+O'], 'Open a file in a new tab (Ctrl+T too)'],
        [['Ctrl+P'], 'Quick open: a file here, recent, or pinned'],
        [['#'], 'Typed first in Quick open: this file\'s headings'],
        [['Ctrl+Enter'], 'In Quick open: open in a new tab'],
        [['Ctrl+Tab', 'Ctrl+Shift+Tab'], 'Next and previous tab'],
        [['Ctrl+1', 'Ctrl+9'], 'Tab 1 to 8; the last tab'],
        [['Ctrl+W'], 'Close the tab (a middle click too)'],
        [['Ctrl+Shift+T'], 'Reopen the last closed tab'],
        [['F5'], 'Reload the file'],
      ],
    },
    {
      title: 'Reading', tile: 'green', icon: 'i-book',
      rows: [
        [['Ctrl+F'], 'Find in the file'],
        [['Enter', 'Shift+Enter'], 'In Find: next and previous hit (F3 too)'],
        [['F8', 'Shift+F8'], 'Next and previous change since you last read it'],
        [['Ctrl+B'], 'Hide or show the side panel'],
        [['F11'], 'Focus: only the text'],
        [['Esc'], 'Close Find, a menu, or Focus'],
        [['Ctrl+Shift+W'], 'Reading width: Comfortable, Wide, Full'],
        [['Ctrl+plus', 'Ctrl+minus'], 'Text size (Ctrl+0 resets)'],
        [['Alt+Left', 'Alt+Right'], 'Back and forward after a link (mouse side buttons too)'],
      ],
    },
    {
      title: 'Links and doing', tile: 'violet', icon: 'i-window',
      rows: [
        ...(tabFirst
          ? ([
            [['Click'], 'A link to a .md file opens in a new tab, in front'],
            [['Ctrl+click'], 'Opens it here instead'],
            [['Shift+click'], 'Opens it in a new tab behind (a middle click too)'],
          ] as Row[])
          : ([
            [['Click'], 'A link to a .md file opens here'],
            [['Ctrl+click'], 'Opens it in a new tab behind (a middle click too)'],
            [['Ctrl+Shift+click'], 'Opens it in a new tab in front'],
          ] as Row[])),
        [['Ctrl+Shift+C'], 'Copy with clean formatting: the selection, else the file'],
        [['Shift+click'], 'On a heading\'s copy button: keep the heading'],
        [['Ctrl+,'], 'Settings'],
        [['Ctrl+/', 'F1'], 'This list'],
      ],
    },
    {
      title: 'Editing', tile: 'amber', icon: 'i-pencil',
      rows: [
        [['Ctrl+E'], 'Edit the file right here; again to stop (Edit and Done too)'],
        [['Esc'], 'Stop editing (saves first)'],
        [['Ctrl+S'], 'Save now (it also saves when you pause)'],
        [['Ctrl+B', 'Ctrl+I'], 'Bold and italic'],
        [['Ctrl+Shift+X'], 'Strikethrough'],
        [['Ctrl+`'], 'Code in the text'],
        [['Ctrl+K'], 'A link (an empty address removes it)'],
        [['Enter'], 'A new paragraph or list item'],
        [['Shift+Enter'], 'A line break in the same block'],
        [['Ctrl+Z', 'Ctrl+Y'], 'Undo and redo (Ctrl+Shift+Z too)'],
        [['Click'], "On a task's box: tick it or clear it"],
        [['Ctrl+click'], 'On a link: follow it'],
        [['Right-click'], 'Cut, copy, paste, insert a block, change a table'],
      ],
    },
    {
      title: 'Blocks and tables', tile: '', icon: 'i-table',
      rows: [
        [['Ctrl+Alt+0'], 'Paragraph'],
        [['Ctrl+Alt+1', 'Ctrl+Alt+6'], 'Heading 1 to 6'],
        [['Ctrl+Shift+8'], 'Bulleted list (again: back to a paragraph)'],
        [['Ctrl+Shift+7'], 'Numbered list'],
        [['Ctrl+Shift+9'], 'Task list'],
        [['Ctrl+Shift+.'], 'Quote, or out of one'],
        [['Ctrl+Alt+C'], 'Code block, or back to text'],
        [['Ctrl+Alt+T'], 'Insert a table (3 by 3, with a header row)'],
        [['Ctrl+Alt+R'], 'Insert a horizontal rule'],
        [['Enter'], 'In a table: a new row below, same column'],
        [['Shift+Enter'], 'In a table: a line break in the cell'],
        [['Tab', 'Shift+Tab'], 'In a table: next and previous cell (a new row at the end)'],
      ],
    },
    {
      title: 'Spelling', tile: 'red', icon: 'i-type',
      rows: [
        [['Ctrl+Alt+S'], 'Spell check on or off'],
        [['F7', 'Shift+F7'], 'Next and previous misspelled word'],
        [['Right-click'], 'On a word with a red line: suggestions, add it to your dictionary, ignore it'],
      ],
    },
  ];
}

function draw() {
  $('km-body').innerHTML = groups()
    .map((g) => {
      const rows = g.rows
        .map(([keys, what]) => `<dt>${keys.map((k) => `<kbd>${esc(k)}</kbd>`).join('')}</dt><dd>${esc(what)}</dd>`)
        .join('');
      return `<div class="grp"><h3><span class="ftile ${g.tile}"><svg class="i"><use href="#${g.icon}"/></svg></span>${esc(g.title)}</h3><dl>${rows}</dl></div>`;
    })
    .join('');
}

export function openKeys() {
  draw();
  app.classList.add('s-keys');
  // The page's own focus, not a Tab: no tip for it.
  focusQuietly($('km-close'));
}

export function closeKeys() {
  if (!keysOpen()) return;
  app.classList.remove('s-keys');
  $('scroller').focus({ preventScroll: true });
}

export function wireKeys() {
  $('km-close').addEventListener('click', closeKeys);
  $('scrim').addEventListener('click', closeKeys);
}
