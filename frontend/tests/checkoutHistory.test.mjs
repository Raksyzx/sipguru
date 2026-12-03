import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';

const directory = await mkdtemp(path.join(process.env.TMPDIR, 'checkout-history-'));
await build({ entryPoints: ['src/lib/attendanceHistory.ts'], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(directory, 'history.cjs'), logLevel: 'silent' });
const { formatHistoryCheckoutTime, formatHistoryTeachingDuration } = createRequire(import.meta.url)(path.join(directory, 'history.cjs'));
test('checkout is displayed in WIB for UTC and zoned receipts', () => {
  assert.equal(formatHistoryCheckoutTime('2026-12-03T13:50:00Z'), '20:50');
  assert.equal(formatHistoryCheckoutTime('2026-12-03T20:50:00+07:00'), '20:50');
  assert.equal(formatHistoryCheckoutTime('2026-12-03T13:50:00'), '20:50');
});
test('legacy and invalid checkout do not fabricate a duration', () => {
  assert.equal(formatHistoryCheckoutTime(undefined), '-');
  assert.equal(formatHistoryCheckoutTime('invalid'), '-');
  assert.equal(formatHistoryTeachingDuration({}), '-');
  assert.equal(formatHistoryTeachingDuration({ teaching_duration_minutes: 45 }), '-');
});
test('completed duration includes zero minutes', () => {
  assert.equal(formatHistoryTeachingDuration({ checkout_time: '2026-12-03T13:50:00Z', teaching_duration_minutes: 0 }), '0 mnt');
  assert.equal(formatHistoryTeachingDuration({ checkout_time: '2026-12-03T13:50:00Z', teaching_duration_minutes: 49 }), '49 mnt');
});
test.after(async () => rm(directory, { recursive: true, force: true }));
