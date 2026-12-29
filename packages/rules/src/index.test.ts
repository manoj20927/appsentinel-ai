import test from 'node:test';
import assert from 'node:assert/strict';
import { loadVerifiedRuleset, maskSecretValue, redactSensitiveText } from './index.js';

test('loads and verifies ruleset SHA-256 manifest', () => {
  const { ruleset, manifest } = loadVerifiedRuleset();
  assert.equal(ruleset.rulesetVersion, '1.0.0');
  assert.equal(manifest.ruleCount, ruleset.rules.length);
  assert.match(manifest.canonicalDigestSha256, /^[a-f0-9]{64}$/);
});

test('masks secret values and redacts synthetic and standard credential patterns', () => {
  const synthetic = 'SYNTH_TEST_KEY_99887766554433221100';
  const redacted = redactSensitiveText(`Found literal ${synthetic} and Bearer eyJhbGciOiJIUzI1NiJ9.abc.def`);
  assert.equal(redacted.includes(synthetic), false);
  assert.equal(redacted.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  assert.equal(redacted.includes('***REDACTED***'), true);
  assert.equal(maskSecretValue('short'), '***REDACTED***');
});
