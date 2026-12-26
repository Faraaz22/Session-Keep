import { createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

export type Keys = { archive: Buffer; index: Buffer; fingerprint: Buffer };

const HEADER = Buffer.from([0x52, 0x43, 0x4c, 1]); // "RCL", format version 1
const NONCE = 24;
const TAG = 16;

/** These labels keep the first working name. Changing them would lock every existing archive. */
const derive = (secret: Buffer, label: string) =>
  Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), `recall/v1/${label}`, 32));

export const deriveKeys = (master: Buffer): Keys => ({
  archive: derive(master, 'archive'),
  index: derive(master, 'index'),
  fingerprint: derive(master, 'fingerprint'),
});

/** Keyed name: equal content gets an equal name, without revealing the content. */
export const fingerprint = (keys: Keys, kind: string, data: Buffer | string) =>
  createHmac('sha256', keys.fingerprint).update(`${kind}\0`).update(data).digest('hex');

/** The name is authenticated too, so one valid file cannot stand in for another. */
const aad = (name: string) => Buffer.concat([HEADER, Buffer.from(name)]);

export function seal(key: Buffer, name: string, plain: Buffer): Buffer {
  const nonce = randomBytes(NONCE);
  const body = xchacha20poly1305(key, nonce, aad(name)).encrypt(zstdCompressSync(plain));
  return Buffer.concat([HEADER, nonce, body]);
}

export function open(key: Buffer, name: string, file: Buffer): Buffer {
  if (file.length < HEADER.length + NONCE + TAG || !file.subarray(0, 4).equals(HEADER))
    throw new Error(`not a readable Sessionkeep file: ${name}`);
  const nonce = file.subarray(4, 4 + NONCE);
  let packed: Uint8Array;
  try {
    packed = xchacha20poly1305(key, nonce, aad(name)).decrypt(file.subarray(4 + NONCE));
  } catch {
    throw new Error(`damaged, altered or locked with a different key: ${name}`);
  }
  return zstdDecompressSync(packed);
}

// Recovery key: 160 random bits as 8 groups of 4, without easily confused characters.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function newRecoveryKey(): string {
  let bits = BigInt('0x' + randomBytes(20).toString('hex'));
  let text = '';
  for (let i = 0; i < 32; i++) {
    text = ALPHABET[Number(bits & 31n)] + text;
    bits >>= 5n;
  }
  return text.match(/.{4}/g)!.join('-');
}

function recoverySecret(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (clean.length !== 32 || [...clean].some((c) => !ALPHABET.includes(c)))
    throw new Error('that does not look like a recovery key (8 groups of 4 characters)');
  return derive(Buffer.from(clean), 'recovery');
}

export const wrapMaster = (recovery: string, vaultId: string, master: Buffer) =>
  seal(recoverySecret(recovery), `master:${vaultId}`, master).toString('base64');

export const unwrapMaster = (recovery: string, vaultId: string, wrapped: string) =>
  open(recoverySecret(recovery), `master:${vaultId}`, Buffer.from(wrapped, 'base64'));
