// Draws the app and menu bar icons. Only needed again if the design changes.
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('node:child_process');
const { mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

// A castle with a keyhole, in one flat shape. app/ui/bits.tsx draws the same.
const CASTLE = 'M24 25h13v10h6.500V25h13v10H63V25h13v50H24zM50 43a8 8 0 0 0-4 14.900L43 69h14l-3-11.100A8 8 0 0 0 50 43z';
const large = (d) => `<path fill-rule="evenodd" transform="translate(-35 -35) scale(1.7)" d="${d}"/>`;
const mark = large(CASTLE);
const alert = large('M24 25h13v10h6.500V25h13v10H63V25h13v50H24zM46 41h8v17h-8zM46 62h8v8h-8z');
const svg = (body, size) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${size}" height="${size}">${body}</svg>`;
const appIcon = `<rect x="10" y="10" width="80" height="80" rx="18.5" fill="#17130a"/><path fill="#f6efdf" fill-rule="evenodd" transform="translate(10 10) scale(.8)" d="${CASTLE}"/>`;

app.whenReady().then(async () => {
  app.dock?.hide();
  const w = new BrowserWindow({ show: false, width: 1024, height: 1024, webPreferences: { offscreen: true } });
  await w.loadURL('data:text/html,<canvas>');
  const png = async (body, size) => {
    const data = await w.webContents.executeJavaScript(`new Promise((done, fail) => {
      const i = new Image(); i.onerror = () => fail(new Error('image')); i.onload = () => {
        const c = document.createElement('canvas'); c.width = c.height = ${size}; c.getContext('2d').drawImage(i, 0, 0, ${size}, ${size}); done(c.toDataURL().split(',')[1]); };
      i.src = 'data:image/svg+xml;base64,${Buffer.from(svg(body, size)).toString('base64')}'; })`);
    return Buffer.from(data, 'base64');
  };
  for (const [name, body] of [['trayTemplate', mark], ['tray-alertTemplate', alert]]) {
    writeFileSync(join(__dirname, `${name}.png`), await png(body, 18));
    writeFileSync(join(__dirname, `${name}@2x.png`), await png(body, 36));
  }
  writeFileSync(join(__dirname, 'logo.svg'), svg(appIcon, 1024));
  writeFileSync(join(__dirname, 'logo.png'), await png(appIcon, 1024));
  const set = join(__dirname, 'icon.iconset');
  mkdirSync(set, { recursive: true });
  for (const s of [16, 32, 128, 256, 512]) {
    writeFileSync(join(set, `icon_${s}x${s}.png`), await png(appIcon, s));
    writeFileSync(join(set, `icon_${s}x${s}@2x.png`), await png(appIcon, s * 2));
  }
  execFileSync('/usr/bin/iconutil', ['-c', 'icns', set, '-o', join(__dirname, 'icon.icns')]);
  rmSync(set, { recursive: true });
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(1); });
