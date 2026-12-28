import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, rmSync } from 'node:fs';
import tailwind from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { build as bundle } from 'esbuild';
import { build as page } from 'vite';

if (!existsSync('build/icon.icns')) {
  const r = spawnSync('node_modules/.bin/electron', ['build/icons.cjs'], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('could not draw the icons');
}
rmSync('dist', { recursive: true, force: true });
await Promise.all([
  bundle({
    entryPoints: { main: 'app/main.ts', preload: 'app/preload.ts', engine: 'app/engine.ts', cli: 'src/cli.ts' },
    outdir: 'dist', outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', format: 'cjs', target: 'node24', define: { 'process.env.NODE_ENV': '"production"' },
    external: ['electron', 'better-sqlite3-multiple-ciphers'], logLevel: 'warning',
  }),
  page({ root: 'app/ui', base: './', logLevel: 'warn', plugins: [react(), tailwind()], build: { outDir: '../../dist/ui', emptyOutDir: true, modulePreload: false } }),
]);
for (const name of ['trayTemplate', 'tray-alertTemplate'])
  for (const scale of ['', '@2x']) cpSync(`build/${name}${scale}.png`, `dist/${name}${scale}.png`);
