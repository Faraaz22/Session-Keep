// Packs the finished disk images with stronger compression than electron-builder offers.
import { execFile } from 'node:child_process';
import { rmSync, statSync } from 'node:fs';
import { promisify } from 'node:util';
import info from '../package.json' with { type: 'json' };

const run = promisify(execFile), mb = (path: string) => `${(statSync(path).size / 1e6).toFixed(0)} MB`;
// The website links to these exact names.
const images = [['arm64', 'release/Sessionkeep.dmg'], ['x64', 'release/Sessionkeep-Intel.dmg']] as const;
await Promise.all(images.map(async ([arch, to]) => {
  const from = `release/Sessionkeep-${info.version}-${arch}.dmg`;
  rmSync(to, { force: true });
  await run('/usr/bin/hdiutil', ['convert', from, '-format', 'ULMO', '-o', to, '-quiet']);
  await run('/usr/bin/hdiutil', ['verify', to, '-quiet']);
  console.log(`${to}: ${mb(from)} became ${mb(to)}`);
  rmSync(from);
}));
