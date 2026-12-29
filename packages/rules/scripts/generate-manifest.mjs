import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rulesPath = join(__dirname, '..', 'rules.json');
const manifestPath = join(__dirname, '..', 'manifest.json');

const raw = readFileSync(rulesPath, 'utf8');
const parsed = JSON.parse(raw);
const canonical = JSON.stringify(parsed);
const sha256 = createHash('sha256').update(canonical, 'utf8').digest('hex');

const manifest = {
  rulesetVersion: parsed.rulesetVersion,
  algorithm: 'sha256',
  canonicalDigestSha256: sha256,
  ruleCount: parsed.rules.length,
  generatedAt: '2026-12-29T00:00:00.000Z',
};

writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(`Generated rules manifest: v${manifest.rulesetVersion} sha256=${sha256}`);
