// Checks ui/index.html: every id is used once (with two, getElementById finds the wrong one), every $('...') lookup in
// the page's scripts (ui-src/*.ts) names an id the page or a script itself makes, and nothing writes a title attribute.
import { readdirSync, readFileSync } from 'node:fs';

const html = readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
const src = new URL('../ui-src/', import.meta.url);
const ts = readdirSync(src).filter((f) => f.endsWith('.ts')).map((f) => readFileSync(new URL(f, src), 'utf8')).join('\n');
const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
const dups = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
const made = [...ts.matchAll(/ id="([^"$]+)"/g)].map((m) => m[1]);
const missing = [...new Set([...ts.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]))].filter((id) => !ids.includes(id) && !made.includes(id));
// Tips are Visor's own (ui-src/tooltip.ts, from data-tip); a title would show the browser's square tip until the
// page moves it, so the page and its scripts never write one.
const titled = [...html.matchAll(/<[^>]*\stitle="/g)].length + [...ts.matchAll(/(?<![\w-])title="|\.title\s*=[^=]|setAttribute\(\s*'title'/g)].length;
if (dups.length || missing.length || titled) {
  if (titled) console.error(`${titled} title attribute(s) in ui/index.html or ui-src/*.ts: use data-tip (tooltip.ts)`);
  if (dups.length) console.error(`Duplicate ids in ui/index.html: ${dups.join(', ')}`);
  if (missing.length) console.error(`The page's scripts look up ids ui/index.html lacks: ${missing.join(', ')}`);
  process.exit(1);
}
console.log(`ui/index.html: ${ids.length} ids, all unique; every lookup in ui-src/*.ts resolves; no title attributes.`);
