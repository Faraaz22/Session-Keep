import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { deriveKeys, newRecoveryKey, unwrapMaster, wrapMaster, type Keys } from './crypto.ts';
import { isMissing, isRunning, writeAtomic } from './files.ts';

const support = (name: string) => join(homedir(), 'Library', 'Application Support', name);
/** The app's first working name. Archives and keys made under it are still used. */
const OLD_NAME = 'Recall';

export function archiveHome(): string {
  if (process.env.SESSIONKEEP_HOME) return process.env.SESSIONKEEP_HOME;
  const home = support('Sessionkeep'), before = support(OLD_NAME);
  return !hasVault(home) && hasVault(before) ? before : home;
}

/** Moves an archive made under the old name. If the old app is still using it, it stays put until next time. */
export function adoptOldArchive() {
  if (process.env.SESSIONKEEP_HOME) return;
  const home = archiveHome(), wanted = support('Sessionkeep');
  if (home !== support(OLD_NAME) || existsSync(wanted)) return;
  try {
    if (isRunning(Number(readFileSync(join(home, 'writer.lock'), 'utf8')))) return;
  } catch (e) {
    if (!isMissing(e)) return;
  }
  renameSync(home, wanted);
  rmSync(join(wanted, 'index'), { recursive: true, force: true }); // rebuilt from the archive
}
export const claudeHome = () => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');

type VaultFile = { format: 1; vaultId: string; lockedMaster?: string };

/** Where the master key lives. Tests set SESSIONKEEP_KEY_FILE to avoid touching the Keychain. */
function saveMaster(vaultId: string, master: Buffer) {
  const hex = master.toString('hex');
  const file = process.env.SESSIONKEEP_KEY_FILE;
  if (file) writeAtomic(file, hex);
  // The key goes through stdin, because command arguments are visible to other programs.
  else spawnSync('/usr/bin/security', ['-i'], { input: `add-generic-password -U -s Sessionkeep -a ${vaultId} -w ${hex}\n` });
  if (!loadMaster(vaultId)?.equals(master)) throw new Error('could not save the key in the Keychain');
}

function loadMaster(vaultId: string): Buffer | undefined {
  const file = process.env.SESSIONKEEP_KEY_FILE;
  let hex: string;
  if (file) {
    if (!existsSync(file)) return;
    hex = readFileSync(file, 'utf8');
  } else {
    const ask = (name: string) => spawnSync('/usr/bin/security', ['find-generic-password', '-s', name, '-a', vaultId, '-w'], { encoding: 'utf8' });
    let r = ask('Sessionkeep');
    if (r.status !== 0) r = ask(OLD_NAME);
    if (r.status !== 0) return;
    hex = r.stdout;
  }
  const key = Buffer.from(hex.trim(), 'hex');
  return key.length === 32 ? key : undefined;
}

const vaultPath = (home: string) => join(home, 'vault.json');

function readVault(home: string): VaultFile {
  if (!existsSync(vaultPath(home))) throw new Error('no archive yet. Run "init" first');
  const vault = JSON.parse(readFileSync(vaultPath(home), 'utf8')) as VaultFile;
  if (vault.format !== 1) throw new Error(`this archive needs a newer Sessionkeep (format ${vault.format})`);
  if (!/^[0-9a-f-]{36}$/.test(vault.vaultId)) throw new Error('vault.json is damaged');
  return vault;
}

/** Creates a vault. A recovery key can be made now or later with replaceRecoveryKey. */
export function createVault(home: string) {
  if (existsSync(vaultPath(home))) throw new Error('an archive already exists here');
  if (existsSync(join(home, 'archive')) && readdirSync(join(home, 'archive')).length)
    throw new Error('found an archive without its vault.json. Restore that file instead of starting again');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const master = randomBytes(32);
  const vaultId = randomUUID();
  saveMaster(vaultId, master);
  const vault: VaultFile = { format: 1, vaultId };
  writeAtomic(vaultPath(home), JSON.stringify(vault, null, 2) + '\n');
}

export const hasRecoveryKey = (home: string) => readVault(home).lockedMaster !== undefined;

export function unlockVault(home: string): Keys {
  const master = loadMaster(readVault(home).vaultId);
  if (!master) throw new Error('the key is missing from the Keychain. Run "recover" with your recovery key');
  return deriveKeys(master);
}

export function recoverVault(home: string, recovery: string) {
  const vault = readVault(home);
  if (!vault.lockedMaster) throw new Error('no recovery key was made for this archive');
  let master: Buffer;
  try {
    master = unwrapMaster(recovery, vault.vaultId, vault.lockedMaster);
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('damaged')) throw new Error('that recovery key does not open this archive');
    throw e;
  }
  saveMaster(vault.vaultId, master);
}

export const hasVault = (home: string) => existsSync(vaultPath(home));

/** Makes a new recovery key. The old one stops working for this archive. */
export function replaceRecoveryKey(home: string): string {
  const vault = readVault(home);
  const master = loadMaster(vault.vaultId);
  if (!master) throw new Error('the key is missing from the Keychain');
  const recovery = newRecoveryKey();
  writeAtomic(vaultPath(home), JSON.stringify({ ...vault, lockedMaster: wrapMaster(recovery, vault.vaultId, master) }, null, 2) + '\n');
  return recovery;
}
