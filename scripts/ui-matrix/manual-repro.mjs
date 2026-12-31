import { spawnSync } from 'node:child_process';
import { prepareInstance, stopInstance } from './instance.ts';
const inst = await prepareInstance({ version: '0.4.0-rc.2', pluginDir: process.cwd(), outDir: '.verify/ui-matrix', log: (m) => console.log('·', m) });
console.log('URL:', inst.url.replace(/token=.*/, 'token=«redacted»'));
const r = spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/cross-kernel/gui-round.ts',
  '--home', inst.home, '--gen', '0.4.0-rc.2', '--shot', '.verify/ui-matrix/manual-ghost.png', '--ws', inst.home + '/ws'],
  { stdio: 'inherit', timeout: 600_000 });
console.log('gui-round exit:', r.status);
stopInstance(inst.home);
