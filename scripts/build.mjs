import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
const skipTypecheck = process.argv.includes('--no-typecheck');

if (!skipTypecheck) {
    const tscBin = path.join(root, 'node_modules', '.bin', 'tsc');
    console.log('[rp-maestro] Running tsc --noEmit...');
    execFileSync(tscBin, ['--noEmit'], { cwd: root, stdio: 'inherit' });
}

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, 'server'), { recursive: true });
fs.mkdirSync(path.join(dist, 'client'), { recursive: true });

const serverEntry = path.join(root, 'src', 'server', 'index.ts');
const clientEntry = path.join(root, 'src', 'client', 'index.ts');
const styleSrc = path.join(root, 'src', 'client', 'style.css');

if (!fs.existsSync(serverEntry)) {
    throw new Error(`Missing server entry: ${serverEntry}`);
}
if (!fs.existsSync(clientEntry)) {
    throw new Error(`Missing client entry: ${clientEntry}`);
}

console.log('[rp-maestro] Bundling server/index.js...');
await esbuild.build({
    entryPoints: [serverEntry],
    outfile: path.join(dist, 'server', 'index.js'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    sourcemap: false,
    logLevel: 'info',
});

console.log('[rp-maestro] Bundling client/index.js...');
await esbuild.build({
    entryPoints: [clientEntry],
    outfile: path.join(dist, 'client', 'index.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    sourcemap: false,
    logLevel: 'info',
});

fs.copyFileSync(path.join(root, 'manifest.json'), path.join(dist, 'manifest.json'));

if (fs.existsSync(styleSrc)) {
    fs.copyFileSync(styleSrc, path.join(dist, 'client', 'style.css'));
} else {
    fs.writeFileSync(path.join(dist, 'client', 'style.css'), '/* RP Maestro styles */\n', 'utf8');
}

fs.writeFileSync(
    path.join(dist, 'package.json'),
    JSON.stringify({ type: 'module', license: 'PolyForm-Noncommercial-1.0.0' }, null, 2) + '\n',
    'utf8',
);

console.log(`[rp-maestro] Build complete -> ${dist}`);
