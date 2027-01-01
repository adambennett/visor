// Every test that needs no window, the independent parts at the same time: the Rust tests, and the page's type check,
// its ids and tips, and the writer, block, and spelling tests, then spell check in the page in headless Chrome.
//   npm test
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const run = (what, command, args) => new Promise((done) => {
  const started = Date.now();
  const p = spawn(command, args, { cwd: root });
  let text = '';
  p.stdout.on('data', (d) => (text += d));
  p.stderr.on('data', (d) => (text += d));
  p.on('error', (err) => (text += err.message));
  p.on('close', (code) => {
    console.log(`${code === 0 ? 'ok  ' : 'FAIL'} ${what} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
    if (code !== 0) console.log(text.trimEnd());
    done(code === 0);
  });
});
const node = (what, ...args) => run(what, process.execPath, args);

const rust = run('Rust tests', 'cargo', ['test', '--workspace']);
// The page's tests run what tsc writes, so that comes first.
const built = await node('type check', join('node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.json');
const page = built ? await Promise.all([
  node('ids and tips', 'scripts/check-page.mjs'),
  node('writer, blocks, and spelling', '--test', ...readdirSync(join(root, 'tests')).filter((f) => f.endsWith('.test.mjs')).map((f) => `tests/${f}`)),
]) : [];
const rustOk = await rust;
// The preview is made with cargo too, so it waits for the Rust tests.
const spell = built && (await node('spell check in the page', 'tests/spell-page.mjs'));
process.exit([rustOk, built, spell, ...page].every(Boolean) ? 0 : 1);
