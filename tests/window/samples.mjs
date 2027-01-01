// The made-up documents the window checks open: long enough to scroll, with the headings, links, and words they look
// for.
import { mkdirSync, writeFileSync } from 'node:fs';
import { doc } from './harness.mjs';

const SENTENCES = [
  'A plant in good soil asks for very little once its roots are down.',
  'Water early, before the sun reaches the beds, and let the surface dry in between.',
  'Most plants forgive a missed day; few forgive a wet week.',
  'Plant the tall rows on the north side so they do not shade the short ones.',
  'Compost goes on in autumn and is ready by the time the first seedlings are moved out.',
  'Keep a label in every row, because by June nobody remembers what was sown where.',
  'The bees find the beans first, then the squash, then everything else at once.',
  'A cold night in May undoes a month of work, so the covers stay close by until June.',
];
/** `n` paragraphs, each different from its neighbors. */
const text = (n, from = 0) => Array.from({ length: n }, (_, i) => [0, 3, 5].map((k) => SENTENCES[(from + i + k) % SENTENCES.length]).join(' ')).join('\n\n');
const sections = (titles, paragraphs = 3) => titles.map((t, i) => `## ${t}\n\n${text(paragraphs, i)}\n`).join('\n');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Writes a.md to f.md, and a note in a subfolder. */
export function writeSamples() {
  const write = (name, content) => writeFileSync(doc(name), content);
  write('a.md', `# Tab A\n\nA link to [the F file](f.md) and one to [F's section](f.md#saving-seed), and [a missing file](missing.md). Some \`code\`.\n\n${sections(MONTHS)}`);
  write('b.md', [
    '# Garden plan', '', text(1), '', '## The beds', '', text(2, 1), '',
    'The name: each bed is called after what grew there first, which is why the carrots are in Beans (`bed-2`).', '',
    'The timer opens the tap in well under a second and shows it with a green light.', '',
    '## Jobs', '', ...MONTHS.map((m, i) => `${i + 1}. **${m}** has one job of its own.`), '',
    sections(['Paths', 'Fences', 'Tools', 'Seeds', 'Sheds', 'Ponds', 'Trees']),
  ].join('\n'));
  write('c.md', `# Compost\n\n${sections(['Bins', 'Leaves', 'Heat', 'Turning'])}`);
  write('d.md', `# Visitors\n\n${sections(['Birds', 'Bees', 'Hedgehogs'])}`);
  write('e.md', `# Weather\n\n${text(1)}\n\n${sections(['Rain', 'Wind', 'Frost'])}`);
  write('f.md', `# Greenhouse handbook\n\n${text(1, 4)}\n\n${sections(['When to water', 'Opening the vents', 'Saving seed', 'Winter'])}`);
  mkdirSync(doc('notes'));
  write('notes/n1.md', '# Note one\n\nIn a subfolder.\n');
}

/** A document of about this many kilobytes. */
export function bigDoc(kilobytes) {
  let out = '# Big file\n\n';
  for (let i = 1; out.length < kilobytes * 1024; i++) out += `## Part ${i}\n\n${text(2, i)}\n\n- One\n- Two with \`code\` and **bold**\n\n`;
  return out;
}
