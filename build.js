import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

await build({
  entryPoints: ['vendor.js'],
  bundle: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  legalComments: 'inline',
  outfile: 'public/vendor.js',
});

// Classic scripts can load from disk in browsers that block local module imports.
await build({
  entryPoints: ['public/app.js'],
  bundle: true,
  format: 'iife',
  target: 'es2022',
  minify: true,
  legalComments: 'inline',
  outfile: 'public/app.bundle.js',
});

const { packages } = JSON.parse(await readFile('package-lock.json', 'utf8'));
const licenses = await Promise.all(Object.entries(packages)
  .filter(([path, metadata]) => path && !metadata.dev)
  .map(async ([path, { version }]) => {
    const license = (await readdir(path)).find((name) => /^license(?:\.|$)/i.test(name));
    if (!license) throw new Error(`Missing license for ${path}`);
    const name = path.split('node_modules/').at(-1);
    const text = await readFile(`${path}/${license}`, 'utf8');
    return `${name} ${version}\n${text.trimEnd()}`;
  }));
await writeFile('public/vendor-LICENSES.txt', licenses.join('\n\n---\n\n') + '\n');

const { version } = packages[''];
const indexPath = 'public/index.html';
const index = await readFile(indexPath, 'utf8');
const releaseLink = /(<a id="release-link" href="[^"]+\/releases\/tag\/)v[^"]+("[^>]*>)v[^<]+/;
if (!releaseLink.test(index)) throw new Error('Missing version link on the app page.');
await writeFile(indexPath, index.replace(releaseLink, (_, url, attributes) => `${url}v${version}${attributes}v${version}`));

const workerPath = 'public/sw.js';
const previousWorker = await readFile(workerPath, 'utf8');
const buildStamp = /^const buildId = '[^']+';/m;
if (!buildStamp.test(previousWorker)) throw new Error('Missing build identifier in the service worker.');
const workerSource = previousWorker.replace(buildStamp, "const buildId = 'development';");
const fingerprint = createHash('sha256').update(workerSource);
const assets = await readdir('public', { withFileTypes: true });
const names = assets.filter((entry) => entry.isFile() && entry.name !== 'sw.js').map((entry) => entry.name).sort();
for (const name of names) {
  fingerprint.update(name).update('\0').update(await readFile(`public/${name}`)).update('\0');
}
const buildId = `${version}+${fingerprint.digest('hex').slice(0, 12)}`;
await writeFile(workerPath, workerSource.replace(buildStamp, `const buildId = '${buildId}';`));
