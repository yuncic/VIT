import { build } from 'esbuild';
import { copyFile, cp, mkdir } from 'node:fs/promises';

await mkdir('dist', { recursive: true });
await mkdir('.test-output', { recursive: true });
await Promise.all([
  build({
    entryPoints: ['src/bridge.ts'],
    bundle: true,
    format: 'iife',
    outfile: 'dist/bridge.js',
    target: 'chrome120',
  }),
  build({
    entryPoints: ['src/content.ts'],
    bundle: true,
    format: 'iife',
    outfile: 'dist/content.js',
    target: 'chrome120',
  }),
  build({
    entryPoints: ['src/render.ts'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: '.test-output/render.mjs',
  }),
  build({
    entryPoints: ['src/markdown-commands.ts'], bundle: true, format: 'esm', platform: 'node',
    outfile: '.test-output/markdown-commands.mjs',
  }),
  build({
    entryPoints: ['src/rich-commands.ts'], bundle: true, format: 'esm', platform: 'node',
    outfile: '.test-output/rich-commands.mjs',
  }),
  build({entryPoints:['src/image-preview.ts'],bundle:true,format:'esm',platform:'node',outfile:'.test-output/image-preview.mjs'}),
  build({entryPoints:['src/image-paste.ts'],bundle:true,format:'esm',platform:'node',outfile:'.test-output/image-paste.mjs'}),
  build({entryPoints:['src/image-transfer.ts'],bundle:true,format:'esm',platform:'node',outfile:'.test-output/image-transfer.mjs'}),
  build({entryPoints:['src/image-drop.ts'],bundle:true,format:'esm',platform:'node',outfile:'.test-output/image-drop.mjs'}),
  build({entryPoints:['src/scroll-sync.ts'],bundle:true,format:'esm',platform:'node',outfile:'.test-output/scroll-sync.mjs'}),
  build({entryPoints:['src/quote-publication.ts'],bundle:true,format:'esm',platform:'node',outfile:'.test-output/quote-publication.mjs'}),
  build({entryPoints:['src/preview-skin.ts'],bundle:true,format:'esm',platform:'node',outfile:'.test-output/preview-skin.mjs'}),
  copyFile('public/manifest.json', 'dist/manifest.json'),
  cp('public/icons', 'dist/icons', { recursive: true }),
  copyFile('src/content.css', 'dist/content.css'),
]);
