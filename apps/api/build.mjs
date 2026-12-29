// One bundled file; npm dependencies stay external. Constructor injection uses explicit @Inject
// tokens because esbuild does not emit decorator metadata.
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

process.chdir(import.meta.dirname);
const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
await build({
  entryPoints: ['src/main.ts'], outfile: 'dist/main.js', bundle: true, platform: 'node', target: 'node22', format: 'esm', sourcemap: true,
  external: Object.keys(dependencies).flatMap((d) => [d, `${d}/*`]),
});
