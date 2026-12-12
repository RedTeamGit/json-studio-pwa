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
