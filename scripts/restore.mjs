// Put a Washbae backup back into a database.
//
//   MONGODB_URI="mongodb+srv://..." DB_NAME=washbae node scripts/restore.mjs washbae-backup-2026-12-18.json
//
// Safety: it refuses to write into a database that already has bills unless you add --replace,
// which first deletes what is there. Try it on a new, empty database name first (DB_NAME=washbae_restore_test).
// Encrypted nightly backups are decrypted first, with the backup key from Settings:
//   openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in washbae-backup.json.gz.enc -out washbae-backup.json.gz -pass pass:YOUR_BACKUP_KEY && gunzip washbae-backup.json.gz
// Staff PINs are not in backups: after a restore, the owner PIN comes from OWNER_PIN and staff PINs are set again in the app.
import { readFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';
import { EJSON } from 'bson';

const file = process.argv[2];
const replace = process.argv.includes('--replace');
const dryRun = process.argv.includes('--check');
if (!file) {
  console.error('Usage: node scripts/restore.mjs <backup.json> [--check] [--replace]');
  process.exit(1);
}
const data = EJSON.parse(readFileSync(file, 'utf8')); // relaxed: plain numbers stay numbers; ids and dates come back typed
if (data.format !== 'washbae-backup-2') {
  console.error('This is not a Washbae backup (or it is an old-format backup from before December 2026).');
  process.exit(1);
}
const sets = Object.keys(data.counts || {});
const summary = sets.map((k) => `${k}: ${data[k].length}`).join(', ');
console.log(`Backup from ${data.exportedAt.toISOString?.() || data.exportedAt}\n${summary}`);
for (const k of sets) {
  if (data[k].length !== data.counts[k]) {
    console.error(`The file is incomplete: ${k} should have ${data.counts[k]} records but has ${data[k].length}.`);
    process.exit(1);
  }
}
if (dryRun) {
  console.log('Check only: the file is complete and readable. Nothing was written.');
  process.exit(0);
}
if (!process.env.MONGODB_URI) {
  console.error('Set MONGODB_URI (and DB_NAME) to the database to restore into.');
  process.exit(1);
}
const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
const db = client.db(process.env.DB_NAME || undefined);
const existing = await db.collection('orders').countDocuments();
if (existing && !replace) {
  console.error(`Database "${db.databaseName}" already has ${existing} bills. Use an empty database, or add --replace to delete and restore.`);
  await client.close();
  process.exit(1);
}
for (const k of sets) {
  const col = db.collection(k);
  if (replace) await col.deleteMany({});
  if (data[k].length) await col.insertMany(data[k], { ordered: false });
  console.log(`Restored ${k}: ${data[k].length}`);
}
if (data.settings) {
  const { _id, ...rest } = data.settings;
  await db.collection('settings').updateOne({ _id: 'shop' }, { $set: rest }, { upsert: true });
  for (const { _id: id, ...own } of data.branchsettings || []) await db.collection('settings').updateOne({ _id: id }, { $set: own }, { upsert: true });
  console.log('Restored shop settings (WhatsApp/Razorpay keys must be entered again).');
}
await client.close();
console.log(`Done. Restored into "${db.databaseName}".`);
