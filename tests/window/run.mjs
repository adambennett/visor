// Checks a built Visor through its real windows: every group of checks in this folder at the same time, each with a
// Visor of its own (harness.mjs). Build first (scripts/build.ps1).
//   node tests/window/run.mjs [group ...] [--loud]
// --loud shows the windows in front with real keyboard focus, one group after another.
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const GROUPS = ['tabs', 'panels', 'settings', 'copy', 'edit', 'blocks', 'tips', 'marks'];
const args = process.argv.slice(2);
const loud = args.includes('--loud');
const wanted = args.filter((a) => GROUPS.includes(a));
const out = resolve(HERE, '..', '..', 'target', 'window-check');
mkdirSync(out, { recursive: true });
rmSync(join(out, 'clipboard.lock'), { recursive: true, force: true });

const run = (group) => new Promise((done) => {
  const started = Date.now();
  const p = spawn(process.execPath, [join(HERE, `${group}.mjs`), ...(loud ? ['--loud'] : [])]);
  let text = '';
  p.stdout.on('data', (d) => (text += d));
  p.stderr.on('data', (d) => (text += d));
  p.on('exit', (code) => {
    // A group that passed says so in one line; one that failed shows what failed, or where it stopped.
    const lines = text.trim().split('\n');
    console.log(`${code ? 'FAIL' : 'ok  '} ${group}: ${lines.at(-1)} (${Math.round((Date.now() - started) / 1000)} s)`);
    if (code) console.log(lines.filter((l) => !/^PASS/.test(l)).join('\n'));
    done(code === 0);
  });
});
const groups = wanted.length ? wanted : GROUPS;
const ok = [];
if (loud) for (const g of groups) ok.push(await run(g));
else ok.push(...(await Promise.all(groups.map(run))));
process.exit(ok.every(Boolean) ? 0 : 1);
