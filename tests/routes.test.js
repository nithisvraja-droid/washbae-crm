import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('no /api route is hidden behind the "Not found" catch-all', () => {
  const src = readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  const at = src.indexOf("app.use('/api', (req, res) => res.status(404)");
  assert.ok(at > 0);
  assert.deepEqual(src.slice(at + 10).match(/app\.\w+\('\/api[^']*'/g), null);
});
