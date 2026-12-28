import { contextBridge, ipcRenderer } from 'electron';
import type { Bridge } from './api.ts';

/** Electron puts its own words in front of errors. Show only ours. */
const ask = async (name: string, ...args: unknown[]) => {
  try {
    return await ipcRenderer.invoke(name, ...args);
  } catch (e) {
    throw new Error(String((e as Error).message).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''));
  }
};
const listen = (channel: string, fn: (value: any) => void) => {
  const on = (_e: unknown, value: unknown) => fn(value);
  ipcRenderer.on(channel, on);
  return () => void ipcRenderer.off(channel, on);
};

const bridge: Bridge = {
  call: (name, ...args) => ask('call', name, args),
  status: () => ask('status'),
  onStatus: (fn) => listen('status', fn),
  settings: () => ask('settings'),
  setOpenAtLogin: (on) => ask('open-at-login', on),
  setAppearance: (a) => ask('appearance', a),
  chooseFolder: (title) => ask('choose-folder', title),
  claudeLink: () => ask('claude-link'),
  connectClaude: (on) => ask('connect-claude', on),
  updates: () => ask('updates'),
  onUpdates: (fn) => listen('updates', fn),
  downloadUpdate: () => ask('download-update'),
  donate: () => ask('donate'),
  openPdf: (...where) => ask('open-pdf', ...where),
  saveFile: (...where) => ask('save-file', ...where),
  shareSession: (key) => ask('share-session', key),
  copy: (text) => ask('copy', text),
  openLink: (url) => ask('open-link', url),
  showArchive: () => ask('show-archive'),
  onMenu: (name, fn) => listen(`menu:${name}`, fn),
};
contextBridge.exposeInMainWorld('bridge', bridge);
