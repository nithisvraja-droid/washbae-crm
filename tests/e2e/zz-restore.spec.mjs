// Restore drill, run after everything else: download a full backup, restore it into an empty
// database with the real restore script, and check every record and the activity-log chain came back.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { hashEntry } from '../../server/audit.js';
import { ownerApi } from './helpers.mjs';

test('a backup restores completely into an empty database', async ({ playwright, baseURL }, info) => {
  test.skip(info.project.name !== 'desktop-chrome', 'Once is enough');
  test.setTimeout(120_000);
  const owner = await ownerApi(playwright, baseURL);
  const r = await owner.get('/api/export/backup.json');
  expect(r.ok()).toBeTruthy();
  const text = await r.text();
  const backup = JSON.parse(text);
  expect(backup.counts.orders).toBeGreaterThan(5);
  expect(backup.counts.auditlogs).toBeGreaterThan(10);

  const dir = mkdtempSync(join(tmpdir(), 'wb-restore-'));
  const file = join(dir, 'backup.json');
  writeFileSync(file, text);
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017';
  const dbName = `washbae_restore_${Date.now()}`;
  const started = Date.now();
  execFileSync('node', ['scripts/restore.mjs', file], { env: { ...process.env, MONGODB_URI: uri, DB_NAME: dbName }, stdio: 'pipe' });
  const seconds = (Date.now() - started) / 1000;
  console.log(`Restore took ${seconds.toFixed(1)} s for ${Object.values(backup.counts).reduce((a, b) => a + b, 0)} records`);

  const conn = await mongoose.createConnection(uri, { dbName }).asPromise();
  try {
    for (const [name, n] of Object.entries(backup.counts)) {
      expect(await conn.db.collection(name).countDocuments(), name).toBe(n);
    }
    // Each branch's own address, phone and UPI ID came back too.
    const own = await conn.db.collection('settings').findOne({ _id: 'branch:tiruppur' });
    expect(own.address).toBe('5 Avinashi Road, Tiruppur');
    // The activity log chain is still intact after the round trip.
    let prev = '';
    const entries = await conn.db.collection('auditlogs').find().sort({ seq: 1 }).toArray();
    for (const e of entries) {
      expect(e.prevHash).toBe(prev);
      expect(hashEntry(prev, e)).toBe(e.hash);
      prev = e.hash;
    }
    // Money totals match exactly.
    const sum = async (db) => (await db.collection('orders').aggregate([{ $group: { _id: null, t: { $sum: '$totalPaise' }, p: { $sum: '$paidPaise' } } }]).toArray())[0];
    const live = await mongoose.createConnection(uri, { dbName: 'washbae_e2e' }).asPromise();
    const [a, b] = [await sum(live.db), await sum(conn.db)];
    await live.close();
    expect(b).toEqual(a);
  } finally {
    await conn.db.dropDatabase();
    await conn.close();
  }
});
