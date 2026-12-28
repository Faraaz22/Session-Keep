import {
  app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, shell, Tray, utilityProcess, type IpcMainInvokeEvent, type UtilityProcess,
} from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { adoptOldArchive, archiveHome } from '../src/vault.ts';
import { writeAtomic } from '../src/files.ts';
import { claudeLink, connectClaude } from './link.ts';
import { updateChecker } from './updates.ts';
import { openPdf } from './pdf.ts';
import { ENGINE_CALLS, THEMES, type Appearance, type EngineApi, type EngineCall, type FileRef, type Settings, type Status } from './api.ts';

adoptOldArchive();
// Keep the browser's own files apart from the archive.
app.setPath('userData', join(archiveHome(), 'app'));

const PAGE = join(__dirname, 'ui', 'index.html');
let window: BrowserWindow | undefined;
let tray: Tray | undefined;
let engine: UtilityProcess | undefined;
let quitting = false;
let restarts = 0;
let status: Status = { phase: 'starting', sessions: 0, memoryFiles: 0, originalsDeleted: 0, bytes: 0, stored: 0, problems: [], notArchived: [], revision: 0, hasRecoveryKey: false, deleted: [] };

const LOOK = join(archiveHome(), 'app', 'appearance.json');
const cleanLook = (a: Partial<Appearance> | undefined): Appearance => ({
  theme: THEMES.find((t) => t === a?.theme) ?? 'petrol',
  mode: a?.mode === 'light' || a?.mode === 'dark' ? a.mode : 'system',
});
let look = cleanLook(undefined);
try {
  look = cleanLook(JSON.parse(readFileSync(LOOK, 'utf8')));
} catch {} // not chosen yet
nativeTheme.themeSource = look.mode;

const updates = updateChecker((u) => {
  window?.webContents.send('updates', u);
  drawTray();
});

let nextId = 0;
const waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();

function setStatus(next: Status) {
  status = next;
  window?.webContents.send('status', status);
  drawTray();
}

function startEngine() {
  const child = utilityProcess.fork(join(__dirname, 'engine.cjs'), [], { serviceName: 'Sessionkeep archiver' });
  engine = child;
  child.on('message', (m: { status?: Status; id?: number; result?: unknown; error?: string }) => {
    if (m.status) {
      if (m.status.phase === 'protecting') restarts = 0;
      return setStatus(m.status);
    }
    const w = waiting.get(m.id!);
    waiting.delete(m.id!);
    if (m.error !== undefined) w?.reject(new Error(m.error));
    else w?.resolve(m.result);
  });
  child.once('exit', () => {
    engine = undefined;
    for (const w of waiting.values()) w.reject(new Error('the archiver stopped unexpectedly'));
    waiting.clear();
    if (quitting) return app.quit();
    const wait = Math.min(60, 2 ** restarts++);
    setStatus({ ...status, phase: 'stopped', message: `The archiver stopped unexpectedly. Restarting in ${wait}s` });
    setTimeout(startEngine, wait * 1000);
  });
}

function showWindow() {
  void app.dock?.show();
  if (window) {
    if (window.isMinimized()) window.restore();
    window.show();
    return window.focus();
  }
  const w = new BrowserWindow({
    width: 1080, height: 680, minWidth: 560, minHeight: 360, show: false, title: 'Sessionkeep',
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 11, y: 10 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1e21' : '#fcfdfd',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false,
      spellcheck: false, partition: 'sessionkeep', // in memory only: conversations never reach a browser cache
    },
  });
  window = w;
  w.once('ready-to-show', () => w.show());
  w.on('closed', () => {
    window = undefined;
    if (!quitting) app.dock?.hide(); // archiving goes on; the menu bar icon stays
  });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.session.setPermissionRequestHandler((_c, _p, answer) => answer(false));
  void w.loadFile(PAGE);
}

const healthy = () => status.phase === 'protecting' && status.problems.length === 0;
function summary(): string {
  switch (status.phase) {
    case 'needs-setup': return 'Sessionkeep is not set up yet';
    case 'needs-key': return 'Not protected: the key is missing';
    case 'stopped': return 'Not protected: archiving has stopped';
    case 'starting': return 'Starting…';
    case 'importing': return 'Importing sessions…';
    case 'protecting':
      return status.problems.length ? `${status.problems.length} problem${status.problems.length === 1 ? '' : 's'} to look at` : `${status.sessions} session${status.sessions === 1 ? '' : 's'} protected`;
  }
}
function drawTray() {
  if (!tray) return;
  const calm = healthy() || status.phase === 'starting' || status.phase === 'importing';
  const image = nativeImage.createFromPath(join(__dirname, calm ? 'trayTemplate.png' : 'tray-alertTemplate.png'));
  image.setTemplateImage(true);
  tray.setImage(image);
  tray.setToolTip(`Sessionkeep: ${summary()}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: summary(), enabled: false },
    { type: 'separator' },
    { label: 'Open Sessionkeep', click: showWindow },
    ...(updates.get().available ? [{ label: `Download version ${updates.get().available!.version}…`, click: () => void updates.download() }] : []),
    { type: 'separator' },
    { label: 'Quit and stop archiving', click: () => app.quit() },
  ]));
}

const settings = (): Settings => ({
  ...look,
  openAtLogin: app.isPackaged && app.getLoginItemSettings().openAtLogin,
  canOpenAtLogin: app.isPackaged, version: app.getVersion(), archiveFolder: archiveHome(),
});

/** Only Sessionkeep's own page may use these. */
function handle(name: string, fn: (...args: any[]) => unknown) {
  const page = pathToFileURL(PAGE).href;
  ipcMain.handle(name, (e: IpcMainInvokeEvent, ...args) => {
    if (e.senderFrame?.url.split(/[?#]/)[0] !== page) throw new Error('not allowed');
    return fn(...args);
  });
}
function askEngine<K extends EngineCall>(name: K, args: Parameters<EngineApi[K]>): Promise<ReturnType<EngineApi[K]>> {
  if (!ENGINE_CALLS.includes(name)) throw new Error('unknown call');
  if (!engine) throw new Error('the archiver is restarting');
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
    engine!.postMessage({ id, name, args });
  });
}
handle('call', (name: EngineCall, args: never) => askEngine(name, args));
handle('status', () => status);
handle('settings', settings);
handle('open-at-login', (on: boolean) => {
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: on === true });
  return settings();
});
handle('appearance', (change: Partial<Appearance>) => {
  look = cleanLook({ ...look, ...change });
  nativeTheme.themeSource = look.mode;
  writeAtomic(LOOK, JSON.stringify(look));
  return settings();
});
handle('choose-folder', async (title: string) => {
  const r = await dialog.showOpenDialog(window!, { message: title, buttonLabel: 'Choose', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? undefined : r.filePaths[0];
});
handle('claude-link', claudeLink);
handle('connect-claude', (on: boolean) => connectClaude(on === true));
handle('updates', updates.get);
handle('download-update', updates.download);
handle('donate', () => shell.openExternal('https://github.com/sponsors/Faraaz22?frequency=one-time'));
handle('open-pdf', async (...where: FileRef) => {
  const file = await askEngine('attached', where);
  if (file.type !== 'application/pdf') throw new Error('this is not a PDF');
  await openPdf(file.name, file.data);
});
const fileName = (s: string) => s.replace(/[\x00-\x1f/\\:]/g, '_').replace(/^\.+/, '');
handle('save-file', async (...where: FileRef) => {
  const file = await askEngine('attached', where);
  const name = fileName(file.name) || 'Attachment';
  const r = await dialog.showSaveDialog(window!, { defaultPath: join(app.getPath('downloads'), name), message: 'The saved copy is not encrypted.' });
  if (r.canceled || !r.filePath) return false;
  writeAtomic(r.filePath, Buffer.from(file.data));
  return true;
});
handle('share-session', async (key: string) => {
  const { title, html } = await askEngine('share', [key]);
  const r = await dialog.showSaveDialog(window!, { defaultPath: join(app.getPath('downloads'), `${fileName(title).slice(0, 80).trim() || 'Session'}.html`), message: 'The saved page is not encrypted.' });
  if (r.canceled || !r.filePath) return;
  writeAtomic(r.filePath, html);
  return r.filePath;
});
handle('copy', (text: string) => clipboard.writeText(text));
handle('open-link', (url: string) => {
  if (/^https?:$/.test(new URL(url).protocol)) return shell.openExternal(url);
});
handle('show-archive', () => shell.openPath(archiveHome()));

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', showWindow);
  app.on('activate', showWindow);
  app.on('window-all-closed', () => {});
  app.on('before-quit', (e) => {
    quitting = true;
    if (!engine) return;
    e.preventDefault(); // let the archiver finish its current save
    engine.postMessage('stop');
    setTimeout(() => app.exit(), 10_000).unref();
  });
  void app.whenReady().then(() => {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: 'Sessionkeep', submenu: [
        { role: 'about' }, { type: 'separator' },
        { label: 'Settings…', accelerator: 'Cmd+,', click: () => (showWindow(), window?.webContents.send('menu:settings')) },
        { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
        { type: 'separator' }, { label: 'Quit and Stop Archiving', accelerator: 'Cmd+Q', click: () => app.quit() },
      ] },
      { label: 'File', submenu: [
        { label: 'Search', accelerator: 'Cmd+K', click: () => (showWindow(), window?.webContents.send('menu:focus-search')) },
        { label: 'Find in Session', accelerator: 'Cmd+F', click: () => window?.webContents.send('menu:find') },
        { type: 'separator' }, { role: 'close' },
      ] },
      { role: 'editMenu' },
      { label: 'View', submenu: [
        { label: 'Show or Hide Sidebar', accelerator: 'Cmd+B', click: () => window?.webContents.send('menu:sidebar') },
        { label: 'Show or Hide All Steps', accelerator: 'Cmd+Shift+T', click: () => window?.webContents.send('menu:steps') },
        { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
      { role: 'windowMenu' },
    ]));
    tray = new Tray(nativeImage.createEmpty());
    drawTray();
    startEngine();
    updates.start();
    // Started by macOS at login: stay in the menu bar.
    if (app.getLoginItemSettings().wasOpenedAtLogin) app.dock?.hide();
    else showWindow();
  });
}
