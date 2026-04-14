import { spawnSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const projectRoot = dirname(scriptDirectory);
const distDirectory = join(projectRoot, 'dist');

rmSync(distDirectory, { recursive: true, force: true });

const compiler = join(projectRoot, 'node_modules', 'typescript', 'lib', 'tsc.js');
const compile = spawnSync(process.execPath, [compiler, '-p', join(projectRoot, 'tsconfig.json')], {
  cwd: projectRoot,
  stdio: 'inherit',
});

if (compile.status !== 0) {
  process.exit(compile.status ?? 1);
}

cpSync(join(projectRoot, 'static'), distDirectory, { recursive: true });
