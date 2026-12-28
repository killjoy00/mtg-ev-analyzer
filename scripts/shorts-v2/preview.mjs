import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { planPick } from './pick.mjs';
import { planShort, CASTER_VOICE, HOST_VOICE, KOKORO_VOICE, NANO_VOICE } from './plan.mjs';
import { fetchOracleMetadata, printId } from '../social-editorial.mjs';

const [source, dest, mode, oracleFile] = process.argv.slice(2).filter(arg => !["--nano", "--caster", "--host", "--pick"].includes(arg));
const voice = process.argv.includes("--host") ? HOST_VOICE : process.argv.includes("--caster") ? CASTER_VOICE : process.argv.includes("--nano") ? NANO_VOICE : KOKORO_VOICE;
if (!source || !dest || !['plan', 'render'].includes(mode))
  throw Error('Expected feature.json output-directory plan|render [oracle-by-print-id.json]');
const read = async (path) => JSON.parse(await readFile(path, 'utf8'));
const data = await read(source),
  f = data.feature ?? data;
planShort(f); // Reject open or malformed inputs before fetching any public card data.
const oracle = oracleFile ? await read(oracleFile) : await fetchOracleMetadata(f.choices);
if (!oracleFile) {
  for (const c of f.choices) {
    const id = printId(c);
    if (oracle[id]) continue;
    await new Promise((done) => setTimeout(done, 150));
    try {
      const r = await fetch('https://api.scryfall.com/cards/' + id, {
        headers: { 'User-Agent': 'PackOne/1.0 (packone.pro)', Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      if (r.ok) oracle[id] = await r.json();
    } catch {
      /* Use the printed cost only. */
    }
  }
}
const plan = process.argv.includes('--pick') ? planPick(f, oracle) : planShort(f, oracle, undefined, { voice });
const out = resolve(dest);
await mkdir(out, { recursive: false });
await writeFile(resolve(out, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
if (mode === 'render') {
  execFileSync('python', [fileURLToPath(new URL('./render.py', import.meta.url)), out], { stdio: 'inherit' });
}
