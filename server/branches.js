// Branches. One app, one database; every bill, booking, expense, price, stock item and cash count belongs to a branch.
//
// The rule is applied in one place, not in every query: a request runs "inside" a branch (inBranch), and the models that
// belong to a branch add that branch to every search, count, change, delete and report by themselves (branchScope).
// Outside any branch (the customer's own pages, the nightly backup) nothing is filtered.
// Records made before there were branches carry no branch and count as the home branch, so nothing had to be rewritten.
import { AsyncLocalStorage } from 'node:async_hooks';
import { InputError } from './bill.js';

// bill = first letters of its bill numbers (GST wants one unbroken series per branch); mark = put before every other number.
export const BRANCHES = [
  { code: 'erode', name: 'Erode', bill: 'WB', mark: '' },
  { code: 'tiruppur', name: 'Tiruppur', bill: 'WT', mark: 'T' },
];
export const HOME = 'erode';
export const CODES = BRANCHES.map((b) => b.code);
const BY_CODE = new Map(BRANCHES.map((b) => [b.code, b]));
export const isBranch = (code) => BY_CODE.has(code);
export const branchInfo = (code) => BY_CODE.get(code) || BY_CODE.get(HOME);
export const branchName = (code) => branchInfo(code).name;
export const branchOf = (doc) => (isBranch(doc?.branch) ? doc.branch : HOME);

const als = new AsyncLocalStorage();
/** Runs fn inside a branch. code = null means every branch; all = the owner is looking at every branch at once. */
export const inBranch = (code, fn, all = false) => als.run({ branch: code || null, all }, (...args) => {
  const out = fn(...args);
  // A Mongoose query only runs when someone waits for it. Start it here, or it would run outside the branch.
  return typeof out?.exec === 'function' && typeof out?.then === 'function' ? out.exec() : out;
});
export const currentBranch = () => als.getStore()?.branch || null;
/** The branch something new belongs to. With every branch on screen there is no right answer, so ask. */
export function needBranch() {
  const s = als.getStore();
  if (s?.branch) return s.branch;
  if (s?.all) throw new InputError(`Choose ${BRANCHES.map((b) => b.name).join(' or ')} first`);
  return HOME;
}
export const matchBranch = (code) => (code === HOME ? { $in: [HOME, null] } : code);

/** Who may work where: the owner everywhere, staff in their own branch, or both if the owner said so. */
export const allowedBranches = (u) => (u?.role === 'owner' || u?.branch === 'both' ? CODES : [isBranch(u?.branch) ? u.branch : HOME]);

/** loose: records that may not belong to any branch (an online payment nobody could match) are shown in every branch. */
export function branchScope(schema, { loose = false } = {}) {
  schema.add({ branch: { type: String, enum: CODES } });
  const cond = (b) => (loose ? { $in: [b, null] } : matchBranch(b));
  schema.pre(['find', 'findOne', 'findOneAndUpdate', 'findOneAndDelete', 'findOneAndReplace', 'updateOne', 'updateMany', 'replaceOne', 'deleteOne', 'deleteMany', 'countDocuments', 'distinct'],
    { query: true, document: false }, function scopeQuery() {
      const b = currentBranch();
      if (b && this.getFilter().branch === undefined) this.where({ branch: cond(b) });
    });
  schema.pre('aggregate', function scopeAggregate() {
    const b = currentBranch();
    if (b) this.pipeline().unshift({ $match: { branch: cond(b) } });
  });
  schema.pre('validate', function setBranch() {
    if (!this.isNew || this.branch) return;
    if (loose) { if (currentBranch()) this.branch = currentBranch(); } else this.branch = needBranch();
  });
}

// ---------- settings ----------
// Shared by every branch: shop name, GSTIN and rate (one GSTIN covers a state), logo, connected apps, Tally ledger names.
// Each branch has its own: these fields, and where its cash book starts.
export const BRANCH_FIELDS = { address: '', phone: '', upiId: '', billFooter: null, machines: [], alertPhones: null, alertEmail: null, racks: { labels: [], perRack: 3 }, hours: '', wentLiveAt: null };
export const BRANCH_BOOKS = { startDate: '', openingCashPaise: 0, openingBankPaise: 0, bankName: '' };
export const settingsId = (code) => (code === HOME ? 'shop' : `branch:${code}`);
/** The shop as one branch sees it. Address, phone and UPI are never borrowed from the other branch: a bill with the wrong
 *  address or UPI ID is worse than one without. Alerts are: until a branch has its own, they go to the main shop. Pure. */
export function branchShop(base, own, code) {
  if (!code || code === HOME) return { ...base, branch: code || undefined, branchName: code ? branchName(code) : undefined, place: base.address };
  const out = { ...base, branch: code, branchName: branchName(code) };
  for (const [k, empty] of Object.entries(BRANCH_FIELDS)) out[k] = own?.[k] ?? (empty === null && k !== 'wentLiveAt' ? base[k] : empty);
  if (!own?.alertPhones?.length && !own?.alertEmail) { out.alertPhones = base.alertPhones; out.alertEmail = base.alertEmail; }
  out.books = { ...base.books };
  for (const [k, empty] of Object.entries(BRANCH_BOOKS)) out.books[k] = own?.books?.[k] ?? empty;
  // What is printed: always says which branch, even before the address is filled in.
  const said = new RegExp(out.branchName, 'i').test(out.address || '');
  out.place = said ? out.address : [`${out.branchName} branch`, out.address].filter(Boolean).join(', ');
  return out;
}
