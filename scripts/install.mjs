import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');

const DEFAULT_TARGET = '/Volumes/SSD4/Work/Silly Tavern/ProjectSigma/extensions/installed/rp-maestro';

function parseTarget(argv) {
    const idx = argv.indexOf('--target');
    if (idx !== -1 && argv[idx + 1]) {
        return path.resolve(argv[idx + 1]);
    }
    return DEFAULT_TARGET;
}

const target = parseTarget(process.argv.slice(2));

const requiredFiles = ['manifest.json', 'package.json', 'server/index.js', 'client/index.js', 'client/style.css'];
for (const rel of requiredFiles) {
    const full = path.join(dist, rel);
    if (!fs.existsSync(full)) {
        console.error(`[rp-maestro] Missing build artifact: ${full}. Run "npm run build" first.`);
        process.exit(1);
    }
}

const parentDir = path.dirname(target);
if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true });
}

// Project Sigma scans extensions/installed/ using dirent.isDirectory(), which returns false for symlinks.
// Always mirror/copy a real directory instead of symlinking.
if (fs.existsSync(target) || (() => { try { fs.lstatSync(target); return true; } catch { return false; } })()) {
    fs.rmSync(target, { recursive: true, force: true });
}

fs.cpSync(dist, target, { recursive: true, force: true });

const stat = fs.lstatSync(target);
if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`[rp-maestro] Target is not a real directory: ${target}`);
}

console.log(`[rp-maestro] Installed (mirrored copy) -> ${target}`);

// The Web Search extension ships beside it (its own AGPL licence) and installs the same way, as a real copy.
const webSrc = path.join(root, 'extras', 'web-search');
const webTarget = path.join(path.dirname(target), 'web-search');
fs.rmSync(webTarget, { recursive: true, force: true });
fs.mkdirSync(webTarget, { recursive: true });
for (const rel of ['manifest.json', 'package.json', 'LICENSE', 'README.md', 'client', 'server']) {
    fs.cpSync(path.join(webSrc, rel), path.join(webTarget, rel), { recursive: true });
}
console.log(`[rp-maestro] Installed Web Search -> ${webTarget}`);
