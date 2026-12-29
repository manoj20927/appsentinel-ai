import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const srcDir = join(__dirname, '..', 'src', 'db', 'migrations');
const dstDir = join(__dirname, '..', 'dist', 'db', 'migrations');
mkdirSync(dstDir, { recursive: true });
cpSync(srcDir, dstDir, { recursive: true });
