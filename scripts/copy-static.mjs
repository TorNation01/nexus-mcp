import { mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const files = [
  ['src/operator-dashboard.html', 'dist/src/operator-dashboard.html'],
];

for (const [from, to] of files) {
  const src = resolve(from);
  const dest = resolve(to);
  if (!existsSync(src)) continue;
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
}
