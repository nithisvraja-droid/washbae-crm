// Time-based one-time codes (RFC 6238), the 6-digit codes shown by Google Authenticator,
// Microsoft Authenticator and similar apps. No outside library: HMAC-SHA1 from Node.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(str) {
  const s = String(str).toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of s) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('Not base32');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export const newSecret = () => base32Encode(randomBytes(20));

/** The code for one 30-second step. */
export function codeAt(secretB32, step, digits = 6) {
  const key = base32Decode(secretB32);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', key).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const n = ((h[off] & 127) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(n % 10 ** digits).padStart(digits, '0');
}
export const stepOf = (ms = Date.now()) => Math.floor(ms / 1000 / 30);

/** Checks a code, allowing one step of clock drift each way. Returns the matching step, or null. */
export function verify(secretB32, code, { now = Date.now(), window = 1, notBefore = -1 } = {}) {
  const c = String(code ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const cur = stepOf(now);
  for (let d = -window; d <= window; d += 1) {
    const step = cur + d;
    if (step <= notBefore) continue; // each code works once
    const want = Buffer.from(codeAt(secretB32, step));
    if (timingSafeEqual(want, Buffer.from(c))) return step;
  }
  return null;
}

export const otpauthUrl = (secret, account, issuer) =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

/** Eight one-time backup codes like 4f7k-9d2m, for a lost phone. */
export const newBackupCodes = () => Array.from({ length: 8 }, () => {
  const s = randomBytes(5).toString('hex').slice(0, 8);
  return `${s.slice(0, 4)}-${s.slice(4)}`;
});
