// Runs inside every desktop build, before the installer is made. The app may contain only its own code: never the server project, .env files, keys or patch backups.
const fs = require('node:fs');
const path = require('node:path');

const SECRET = /(^|\/)(\.env(\..*)?|.*\.(pem|p12|jks|keystore)|keystore\.properties|.*\.bak-[^/]*)$/i;
const problemsIn = (files) => files.map((f) => f.replace(/\\/g, '/')).filter((f) => SECRET.test(f) || /(^|\/)node_modules\/sherz-/.test(f));
const linkedDeps = (pkg) => Object.entries({ ...pkg.dependencies, ...pkg.optionalDependencies }).filter(([, v]) => /^(file|link):|^\.{0,2}[\\/]/.test(v)).map(([k]) => k);

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out); else out.push(path.relative(base, p));
  }
  return out;
}

exports.problemsIn = problemsIn;
exports.linkedDeps = linkedDeps;
exports.beforePack = async (ctx) => {
  const bad = linkedDeps(JSON.parse(fs.readFileSync(path.join(ctx.packager.projectDir, 'package.json'), 'utf8')));
  if (bad.length) throw new Error(`BUILD STOPPED: apps/desktop/package.json depends on a local folder (${bad.join(', ')}). It would be packed into the app with everything in it, .env included. Remove that line and run npm install inside apps/desktop.`);
};
exports.afterPack = async (ctx) => {
  const res = ctx.packager.getResourcesDir(ctx.appOutDir), asar = path.join(res, 'app.asar');
  const files = walk(res);
  if (fs.existsSync(asar)) { const m = await import('@electron/asar'); files.push(...(m.listPackage || m.default.listPackage)(asar, {})); }
  const bad = problemsIn(files);
  if (bad.length) { fs.rmSync(ctx.appOutDir, { recursive: true, force: true }); throw new Error(`BUILD STOPPED: private files were packed into the app and the output was deleted: ${bad.slice(0, 8).join(', ')}`); }
  console.log(`  • package check passed: ${files.length} files, no private files`);
};
