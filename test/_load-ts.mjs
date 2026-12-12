import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const cache = new Map();

/**
 * Bundles a TypeScript module under `src/` in memory via esbuild and imports it as ESM.
 * Keeps `node --test test/*.test.mjs` working on Node 22 without modifying `package.json`.
 */
export async function loadTs(relPath) {
    const abs = path.resolve(root, relPath);
    if (cache.has(abs)) return cache.get(abs);

    const result = await esbuild.build({
        entryPoints: [abs],
        bundle: true,
        format: 'esm',
        platform: 'node',
        target: 'node22',
        write: false,
    });

    const code = result.outputFiles[0].text;
    const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
    const mod = await import(dataUrl);
    cache.set(abs, mod);
    return mod;
}
