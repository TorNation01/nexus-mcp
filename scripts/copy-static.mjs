import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const srcHtml = join(root, 'src', 'operator-dashboard.html');
const outDir = join(root, 'dist', 'src');
const outHtml = join(outDir, 'operator-dashboard.html');

if (existsSync(srcHtml)) {
  mkdirSync(outDir, { recursive: true });
  copyFileSync(srcHtml, outHtml);
}
