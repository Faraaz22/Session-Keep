// Draws the installer window's background. Only needed again if the steps change.
// Finder counts the title bar in the height, so the last 34 points stay empty.
// Once the app is signed with an Apple Developer ID, only step 1 is needed.
const { app, BrowserWindow } = require('electron');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

const page = `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:Archivo;src:url(${pathToFileURL(join(__dirname, '../docs/archivo.woff2'))});font-weight:100 900;font-stretch:62% 125%}
*{box-sizing:border-box;margin:0}body{width:640px;height:600px;background:#ffc53d;color:#17130a;font:15px/1.4 Archivo;position:relative;overflow:hidden}
div{position:absolute;left:36px}b{display:block;font-size:21px;font-weight:750;font-stretch:90%;letter-spacing:-.01em;line-height:1.2;margin-bottom:3px}
i{position:absolute;left:0;top:-5px;font:750 30px/1 Archivo;font-stretch:80%}p{padding-left:32px}hr{position:absolute;left:36px;right:36px;border:0;border-top:2px solid #17130a}
svg{position:absolute;left:286px;top:118px;width:68px;height:44px;fill:none;stroke:#17130a;stroke-width:5}</style>
<div style="top:28px"><i>1</i><p><b>Drag Sessionkeep to Applications</b></p></div>
<svg viewBox="0 0 68 44"><path d="M2 22h60M44 4l18 18-18 18"/></svg>
<hr style="top:236px"><div style="top:254px;right:36px"><i>2</i><p><b>Open it from Applications, then click Done</b>macOS shows a warning, because the app isn't signed with Apple yet.</p></div>
<hr style="top:322px"><div style="top:340px;right:36px"><i>3</i><p><b>Allow it once</b>Go to System Settings → Privacy &amp; Security, scroll down to Security, and click Open Anyway.</p></div>
<hr style="top:426px"><div style="top:454px;width:430px"><p><b>Prefer Terminal?</b>Open this file and copy the command. It replaces step 3.</p></div>`;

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
