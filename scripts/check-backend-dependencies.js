const { readFileSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const electronOnly = new Set(['electron-updater']);
const readJson = filename => JSON.parse(readFileSync(path.join(root, filename), 'utf8'));
const rootDeps = readJson('package.json').dependencies || {};
const backendDeps = readJson('backend/package.json').dependencies || {};
const rootLock = readJson('package-lock.json').packages;
const backendLock = readJson('backend/package-lock.json').packages;
const packagedBackendDeps = Object.fromEntries(Object.entries(rootDeps).filter(([name]) => !electronOnly.has(name)));
const mismatches = [];

function compareDeps(left, right, leftFile, rightFile) {
  const names = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const name of names) {
    if (left[name] !== right[name]) {
      mismatches.push(`${name}: ${leftFile} has ${left[name] ?? '(missing)'}, ${rightFile} has ${right[name] ?? '(missing)'}`);
    }
  }
}

compareDeps(packagedBackendDeps, backendDeps, 'package.json', 'backend/package.json');
compareDeps(rootDeps, rootLock?.['']?.dependencies || {}, 'package.json', 'package-lock.json');
compareDeps(backendDeps, backendLock?.['']?.dependencies || {}, 'backend/package.json', 'backend/package-lock.json');

for (const name of Object.keys(backendDeps)) {
  const key = `node_modules/${name}`;
  const packaged = rootLock?.[key];
  const standalone = backendLock?.[key];
  if (!packaged || !standalone) {
    mismatches.push(`${name}: missing resolved package in ${packaged ? 'backend/package-lock.json' : 'package-lock.json'}`);
    continue;
  }
  compareDeps(
    { version: packaged.version, resolved: packaged.resolved, integrity: packaged.integrity },
    { version: standalone.version, resolved: standalone.resolved, integrity: standalone.integrity },
    `${name} in package-lock.json`,
    `${name} in backend/package-lock.json`,
  );
}

if (mismatches.length) {
  console.error('Backend runtime dependencies differ between Electron and standalone installs:');
  for (const mismatch of mismatches) console.error(`- ${mismatch}`);
  process.exitCode = 1;
} else {
  console.log('Backend runtime dependencies and locked resolutions match.');
}
