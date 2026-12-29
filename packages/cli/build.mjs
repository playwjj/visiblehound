// Bundles the private core package into the published CLI; npm dependencies stay external.
import { copyFileSync } from 'node:fs';
import { build } from 'esbuild';

process.chdir(import.meta.dirname);
await build({
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/cli.js',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: ['@anthropic-ai/sdk', '@anthropic-ai/sdk/*', 'cheerio', 'commander', 'ipaddr.js', 'zod'],
  banner: { js: '#!/usr/bin/env node' },
});
for (const f of ['README.md', 'LICENSE']) copyFileSync(`../../${f}`, f);
