// Draws the installer window's background. Only needed again if the steps change.
// Finder counts the title bar in the height, so the last 34 points stay empty.
// Once the app is signed with an Apple Developer ID, only step 1 is needed.
const { app, BrowserWindow } = require('electron');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

const page = `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:Archivo;src:url(${pathToFileURL(join(__dirname, '../docs/archivo.woff2'))});font-weight:100 900;font-stretch:62% 125%}
*{box-sizing:border-box;margin:0}body{width:640px;height:600px;background:#fff;color:#1d1d1f;font:14px/1.45 Archivo;position:relative;overflow:hidden}
div{position:absolute;left:36px;right:36px;padding-left:36px;color:#5c5c61}b{display:block;font-size:17px;font-weight:650;line-height:24px;margin-bottom:2px;color:#1d1d1f}
i{position:absolute;left:0;top:0;width:24px;height:24px;border-radius:50%;background:#1d1d1f;color:#fff;font:650 13px/24px Archivo;text-align:center}
section{position:absolute;left:0;right:0;top:0;height:232px;background:#f4f4f5;border-bottom:1px solid #e2e2e5}
code{display:block;width:400px;margin-top:8px;padding:11px 13px;border-radius:7px;background:#1d1d1f;color:#f4f4f5;font:12px/1.55 Menlo;white-space:pre}
svg{position:absolute;left:296px;top:122px;width:48px;height:36px;fill:none;stroke:#9a9aa0;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}</style>
<section></section><div style="top:24px"><i>1</i><b>Drag Sessionkeep to Applications</b></div>
<svg viewBox="0 0 48 36"><path d="M3 18h40M30 5l13 13-13 13"/></svg>
<div style="top:254px"><i>2</i><b>Open it from Applications, then click Done</b>macOS shows a warning, because the app isn't signed with Apple yet.</div>
<div style="top:324px"><i>3</i><b>Allow it once</b>Go to System Settings → Privacy &amp; Security, scroll down and click Open Anyway.</div>
<div style="top:398px"><b style="font-size:14px">Or simply paste this in Terminal:</b><code>xattr -dr com.apple.quarantine \\
  /Applications/Sessionkeep.app &amp;&amp;
  open /Applications/Sessionkeep.app</code><p style="margin-top:8px">To copy it, open the file on the right.</p></div>`;

app.whenReady().then(async () => {
  app.dock?.hide();
  const file = join(app.getPath('temp'), 'sessionkeep-background.html');
  writeFileSync(file, page);
  for (const [scale, name] of [[1, 'background.png'], [2, 'background@2x.png']]) {
    const w = new BrowserWindow({ show: false, width: 640, height: 600, useContentSize: true, webPreferences: { offscreen: { deviceScaleFactor: scale } } });
    await w.loadFile(file);
    await w.webContents.executeJavaScript('document.fonts.ready.then(() => 0)');
    await new Promise((r) => setTimeout(r, 500));
    writeFileSync(join(__dirname, name), (await w.webContents.capturePage()).toPNG({ scaleFactor: scale }));
  }
  app.exit(0);
});
