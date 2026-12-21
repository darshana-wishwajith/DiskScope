import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const outFile = path.resolve('dist-server', 'server.cjs');
fs.mkdirSync(path.dirname(outFile), { recursive: true });

await build({
  entryPoints: ['server.ts'],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: outFile,
  external: ['vite', 'esbuild', '@tailwindcss/vite', '@vitejs/plugin-react', 'electron'],
  sourcemap: false,
  logLevel: 'info',
});

console.log(`Bundled server for Electron at ${outFile}`);
