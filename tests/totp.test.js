import test from 'node:test';
import assert from 'node:assert/strict';
import { base32Encode, base32Decode, codeAt, verify, stepOf, newSecret, newBackupCodes, otpauthUrl } from '../server/totp.js';

// RFC 6238 appendix B: secret "12345678901234567890" (ASCII), SHA-1, 8 digits.
const RFC = base32Encode(Buffer.from('12345678901234567890'));

test('base32 round trip', () => {
  assert.equal(RFC, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(base32Decode(RFC).toString(), '12345678901234567890');
  const s = newSecret();
  assert.equal(s.length, 32);
  assert.deepEqual(base32Decode(base32Encode(base32Decode(s))), base32Decode(s));
});

test('codes match the RFC 6238 test vectors', () => {
  const cases = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']];
  for (const [t, want] of cases) assert.equal(codeAt(RFC, Math.floor(t / 30), 8), want, `t=${t}`);
  assert.equal(codeAt(RFC, 1), '287082'); // the same, as 6 digits
});

test('verify allows one step of drift and rejects reuse and junk', () => {
  const now = 1111111111 * 1000;
  const step = stepOf(now);
  assert.equal(verify(RFC, codeAt(RFC, step), { now }), step);
  assert.equal(verify(RFC, codeAt(RFC, step - 1), { now }), step - 1);
  assert.equal(verify(RFC, codeAt(RFC, step + 1), { now }), step + 1);
  assert.equal(verify(RFC, codeAt(RFC, step - 3), { now }), null);
  assert.equal(verify(RFC, codeAt(RFC, step), { now, notBefore: step }), null); // already used
  assert.equal(verify(RFC, '12345', { now }), null);
  assert.equal(verify(RFC, 'abcdef', { now }), null);
});

test('backup codes and the authenticator link', () => {
  const c = newBackupCodes();
  assert.equal(c.length, 8);
  assert.ok(c.every((x) => /^[0-9a-f]{4}-[0-9a-f]{4}$/.test(x)));
  assert.equal(new Set(c).size, 8);
  assert.match(otpauthUrl('ABC', 'Owner', 'Washbae'), /^otpauth:\/\/totp\/Washbae:Owner\?secret=ABC&issuer=Washbae/);
});
