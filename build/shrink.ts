// Packs the finished disk image with stronger compression than electron-builder offers.
import { execFileSync } from 'node:child_process';
import { rmSync, statSync } from 'node:fs';
import info from '../package.json' with { type: 'json' };

const from = `release/Sessionkeep-${info.version}-arm64.dmg`, to = 'release/Sessionkeep.dmg';
const mb = (path: string) => `${(statSync(path).size / 1e6).toFixed(0)} MB`;
rmSync(to, { force: true });
execFileSync('/usr/bin/hdiutil', ['convert', from, '-format', 'ULMO', '-o', to, '-quiet']);
execFileSync('/usr/bin/hdiutil', ['verify', to, '-quiet']);
console.log(`${to}: ${mb(from)} became ${mb(to)}`);
rmSync(from);
