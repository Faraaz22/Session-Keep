// Shows a PDF in its own window, straight from memory. Nothing is written to disk, and it cannot reach the internet.
import { randomUUID } from 'node:crypto';
import { BrowserWindow, protocol, session } from 'electron';

const SCHEME = 'sessionkeep-pdf';
protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } }]);

const open = new Map<string, Uint8Array>();
let ready = false;
function prepare() {
  const own = session.fromPartition('pdf'); // in memory only
  if (ready) return own;
  ready = true;
  own.protocol.handle(SCHEME, (q) => {
    const data = open.get(new URL(q.url).hostname);
    return data ? new Response(new Uint8Array(data), { headers: { 'content-type': 'application/pdf' } }) : new Response(null, { status: 404 });
  });
  own.webRequest.onBeforeRequest((q, answer) => answer({ cancel: /^(https?|wss?|ftp|file):/.test(q.url) }));
  own.setPermissionRequestHandler((_c, _p, answer) => answer(false));
  return own;
}

export async function openPdf(name: string, data: Uint8Array) {
  if (Buffer.from(data.subarray(0, 1024)).indexOf('%PDF-') < 0) throw new Error('this PDF is damaged. You can still save a copy');
  const id = randomUUID();
  open.set(id, data);
  const w = new BrowserWindow({
    width: 860, height: 960, title: name,
    webPreferences: { session: prepare(), sandbox: true, contextIsolation: true, nodeIntegration: false, plugins: true },
  });
  w.on('page-title-updated', (e) => e.preventDefault());
  w.on('closed', () => open.delete(id));
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  await w.loadURL(`${SCHEME}://${id}/${encodeURIComponent(name)}`);
}
