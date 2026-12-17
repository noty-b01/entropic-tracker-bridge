import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const baseManifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const version = baseManifest.version;
const distDir = path.join(root, 'dist');
fs.mkdirSync(distDir, { recursive: true });

const EXCLUDE = new Set([
  '.git', '.github', '.gitignore', 'node_modules', 'dist',
  'build-stores.mjs', 'README.md', 'LICENSE', 'package.json', 'package-lock.json',
]);

function copyRuntimeFiles(srcDir, dstDir) {
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (EXCLUDE.has(ent.name) || ent.name.startsWith('.')) continue;
    if (/\.(zip|xpi|md|sh|mjs)$/i.test(ent.name)) continue;
    if (srcDir === root && /^manifest.*\.json$/i.test(ent.name)) continue;

    const src = path.join(srcDir, ent.name);
    const dst = path.join(dstDir, ent.name);
    if (ent.isDirectory()) {
      fs.mkdirSync(dst, { recursive: true });
      copyRuntimeFiles(src, dst);
    } else {
      fs.copyFileSync(src, dst);
    }
  }
}

function buildTarget(target, manifestObj) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `entropic-bridge-${target}-`));
  const outZip = path.join(distDir, `entropic-bridge-${version}-${target}.zip`);
  try {
    copyRuntimeFiles(root, tmp);
    fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(manifestObj, null, 2) + '\n', 'utf8');
    if (fs.existsSync(outZip)) fs.unlinkSync(outZip);
    if (process.platform === 'win32') {
      const entries = fs.readdirSync(tmp);
      execFileSync('tar', ['-a', '-cf', outZip, ...entries], { cwd: tmp });
    } else {
      execFileSync('zip', ['-rq', outZip, '.'], { cwd: tmp });
    }    console.log(`[OK] ${outZip}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// 1. Package Chrome / Brave / Edge / Opera
const chromeManifest = structuredClone(baseManifest);
chromeManifest.background = { service_worker: 'background.js' };
delete chromeManifest.browser_specific_settings;
buildTarget('chrome', chromeManifest);

// 2. Package Firefox (AMO)
const firefoxManifest = structuredClone(baseManifest);
firefoxManifest.background = { scripts: ['background.js'] };
firefoxManifest.browser_specific_settings = {
  gecko: {
    id: 'bridge@entropic-tracker.com',
    strict_min_version: '127.0',
    data_collection_permissions: {
      required: ['none'],
    },
  },
};
buildTarget('firefox', firefoxManifest);