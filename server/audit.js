// Tamper-evident audit log.
// Every entry is chained to the one before it: hash = sha256(previous hash + this entry). Changing,
// removing or reordering any stored entry breaks the chain from that point on, and verifyAudit() says where.
// Entries are written one at a time (a queue), so the chain stays in order even when requests overlap.
import { createHash } from 'node:crypto';
import { AuditLog } from './models.js';
import { currentBranch } from './branches.js';

const sortKeys = (v) => {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
};
/** The exact text that is hashed for one entry. Pure, so it is unit-tested. */
export function entryText(e) {
  return JSON.stringify(sortKeys({
    seq: e.seq, at: new Date(e.at).toISOString(), action: e.action, kind: e.kind || 'other',
    by: { id: e.by?.id || '', name: e.by?.name || '', role: e.by?.role || '' },
    ip: e.ip || '', ref: e.ref || '', summary: e.summary || '', ok: e.ok !== false,
    before: e.before ?? null, after: e.after ?? null,
    ...(e.branch ? { branch: e.branch } : {}), // only when there is one, so entries from before branches still hash the same
  }));
}
export const hashEntry = (prevHash, e) => createHash('sha256').update(`${prevHash || ''}\n${entryText(e)}`).digest('hex');

// Values are stored as plain JSON (dates become text) so the stored entry hashes the same when read back.
const plain = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v, (k, x) => (typeof x === 'string' && x.length > 300 ? `${x.slice(0, 300)}…` : x))));
const SECRET = /pin|password|secret|token|key|otp|code|ticket/i;
/** Removes anything secret before it is written down: PINs, keys, login codes. */
export function redact(v, depth = 0) {
  if (!v || typeof v !== 'object' || depth > 4) return v;
  if (Array.isArray(v)) return v.slice(0, 40).map((x) => redact(x, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = SECRET.test(k) && k !== 'clientId' ? '[hidden]' : redact(x, depth + 1);
  return out;
}

let queue = Promise.resolve();
let head = null; // { seq, hash } of the last entry, cached after the first write

async function write(entry) {
  for (let attempt = 0; attempt < 5; attempt++) {
    if (!head) {
      const last = await AuditLog.findOne().sort({ seq: -1 }).select('seq hash').lean();
      head = last ? { seq: last.seq, hash: last.hash } : { seq: 0, hash: '' };
    }
    const e = {
      seq: head.seq + 1, at: new Date(), action: entry.action, kind: entry.kind || 'other',
      // Always an object: the database keeps an empty one, and the hash must match what is read back.
      by: { id: String(entry.by?.id || entry.by?._id || ''), name: entry.by?.name || '', role: entry.by?.role || '' },
      ip: entry.ip || '', ref: entry.ref ? String(entry.ref).slice(0, 60) : '', summary: entry.summary ? String(entry.summary).slice(0, 300) : '',
      ok: entry.ok !== false, before: plain(redact(entry.before)), after: plain(redact(entry.after)), ...(entry.branch ? { branch: entry.branch } : {}), prevHash: head.hash,
    };
    e.hash = hashEntry(head.hash, e);
    try {
      await AuditLog.create(e);
      head = { seq: e.seq, hash: e.hash };
      return e;
    } catch (err) {
      if (err?.code === 11000) { head = null; continue; } // another server wrote first: re-read the end of the chain
      throw err;
    }
  }
  throw new Error('Could not write the audit entry');
}

/** Adds an entry. Never throws: a failed audit write is reported in the server log, not to the user. */
export function audit(given) {
  const entry = { ...given, branch: given.branch || currentBranch() || undefined };
  const p = queue.then(() => write(entry));
  queue = p.catch((e) => { console.error('audit:', e.message); });
  return p.catch(() => null);
}

/** Walks the whole chain. Returns { ok, count, brokenAt, reason }. */
export async function verifyAudit() {
  let prev = '';
  let expected = 1;
  let count = 0;
  for await (const e of AuditLog.find().sort({ seq: 1 }).lean().cursor()) {
    if (e.seq !== expected) return { ok: false, count, brokenAt: expected, reason: `Entry ${expected} is missing` };
    if (e.prevHash !== prev) return { ok: false, count, brokenAt: e.seq, reason: `Entry ${e.seq} does not follow the one before it` };
    if (hashEntry(prev, e) !== e.hash) return { ok: false, count, brokenAt: e.seq, reason: `Entry ${e.seq} was changed after it was written` };
    prev = e.hash; expected += 1; count += 1;
  }
  return { ok: true, count, head: prev };
}
export const resetAuditHead = () => { head = null; };
