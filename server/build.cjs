const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');

const root = __dirname;
const source = path.join(root, 'site-api');
const expected = ['_shared.ts', '_score.ts', '_video.ts', 'config/route.ts', 'analyze/route.ts', 'music/route.ts'];
for (const file of expected) {
  if (!fs.existsSync(path.join(source, file))) {
    throw new Error(`Missing original MUPU API source: ${file}`);
  }
}

const zod = require.resolve('zod');
function resolvedFile(base) {
  for (const candidate of [base, `${base}.ts`, `${base}.js`, `${base}.cjs`, `${base}.mjs`, `${base}.json`, path.join(base, 'index.js'), path.join(base, 'index.cjs')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return undefined;
}
esbuild.build({
  absWorkingDir: root,
  // Feeding the entry source avoids resolving an absolute Windows path before
  // the plugin has a chance to bind imports to this project directory.
  stdin: {
    contents: fs.readFileSync(path.join(root, 'src/api-entry.cjs'), 'utf8'),
    resolveDir: path.join(root, 'src'),
    sourcefile: 'api-entry.cjs',
    loader: 'js',
  },
  outfile: 'dist/api.cjs',
  bundle: true,
  packages: 'bundle',
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  logLevel: 'info',
  legalComments: 'none',
  plugins: [{
    name: 'desktop-api-adapters',
    setup(build) {
      build.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: 'cloudflare:workers', namespace: 'mupu-desktop-env' }));
      build.onLoad({ filter: /.*/, namespace: 'mupu-desktop-env' }, () => ({ contents: 'export const env = process.env;', loader: 'js' }));
      build.onResolve({ filter: /^zod$/ }, () => ({ path: zod, namespace: 'mupu-desktop-source' }));
      build.onResolve({ filter: /^\./ }, args => {
        const base = path.resolve(args.importer ? path.dirname(args.importer) : args.resolveDir, args.path);
        const file = resolvedFile(base);
        return file ? { path: file, namespace: 'mupu-desktop-source' } : { errors: [{ text: `Missing source: ${args.path}` }] };
      });
      build.onLoad({ filter: /.*/, namespace: 'mupu-desktop-source' }, args => ({
        contents: fs.readFileSync(args.path, 'utf8'),
        loader: args.path.endsWith('.ts') ? 'ts' : args.path.endsWith('.json') ? 'json' : 'js',
        resolveDir: path.dirname(args.path),
      }));
    },
  }],
}).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
