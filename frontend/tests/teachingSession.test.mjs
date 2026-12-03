import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const directory = await mkdtemp(path.join(process.env.TMPDIR || '/home/raksyz/.hermes/cache/scratch', 'teaching-ui-'));
let component;
try {
  await build({
    entryPoints: ['src/components/TeachingSessionRow.tsx'],
    outfile: path.join(directory, 'row.cjs'), bundle: true, platform: 'node', format: 'cjs',
    jsx: 'automatic', external: ['react', 'react-dom', 'lucide-react'], logLevel: 'silent',
  });
  component = require(path.join(directory, 'row.cjs'));
} catch (error) {
  component = { loadError: error.message };
}

const session = {
  attendance_log_id: 'log-1', schedule_id: 'schedule-1',
  grade_name: 'X RPL', subject_name: 'Matematika', room_name: 'Ruang A',
  start_time: '20:00:00', end_time: '21:00:00',
  checkin_time: '2026-12-03T20:00:30+07:00', checkout_time: null,
  teaching_duration_minutes: null, duration_minutes: null,
  checkout_available_at: '2026-12-03T20:50:00+07:00', can_checkout: false,
};
function render(overrides = {}, props = {}) {
  assert.ok(component.TeachingSessionRow, component.loadError || 'TeachingSessionRow missing');
  return renderToStaticMarkup(React.createElement(component.TeachingSessionRow, {
    session: { ...session, ...overrides }, now: Date.parse('2026-12-03T20:49:59+07:00'),
    busy: false, onCheckout: () => {}, ...props,
  }));
}

test('shows scan time and disabled checkout beside the schedule before H-10', () => {
  const html = render();
  assert.match(html, /X RPL/);
  assert.match(html, /Matematika/);
  assert.match(html, /Scan masuk/);
  assert.match(html, /20:00:30/);
  assert.match(html, /WIB/);
  assert.match(html, /button[^>]*\sdisabled=""/);
  assert.match(html, /Aktif mulai/);
  assert.match(html, /20:50:00/);
  assert.match(html, /flex[^\"]*items-center[^\"]*justify-between/);
});

test('automatically enables checkout at H-10 despite stale can_checkout flag', () => {
  const html = render({}, { now: Date.parse(session.checkout_available_at) });
  assert.doesNotMatch(html, /button[^>]*\sdisabled=""/);
  assert.match(html, />Keluar<|>Keluar</);
});

test('keeps checkout usable after end and midnight', () => {
  const html = render({}, { now: Date.parse('2026-12-04T01:00:00+07:00') });
  assert.doesNotMatch(html, /button[^>]*\sdisabled=""/);
  assert.match(html, /Belum keluar/);
  assert.match(html, /03\/12\/2026/);
});

test('records completed receipt instead of another checkout button', () => {
  const html = render({ checkout_time: '2026-12-03T20:50:30+07:00', teaching_duration_minutes: 50 });
  assert.doesNotMatch(html, /<button/);
  assert.match(html, /Selesai/);
  assert.match(html, /20:50:30/);
  assert.match(html, /50 menit/);
});

test('blocks duplicate checkout while saving and exposes busy state', () => {
  const html = render({}, { now: Date.parse(session.checkout_available_at), busy: true });
  assert.match(html, /button[^>]*\sdisabled=""/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /Menyimpan/);
});

test('invalid cutoff never unlocks and long names remain readable', () => {
  const html = render({ checkout_available_at: 'bad', subject_name: 'Pemrograman '.repeat(12) }, { now: Date.parse('2026-12-04T01:00:00+07:00') });
  assert.match(html, /button[^>]*\sdisabled=""/);
  assert.match(html, /break-words/);
});

test.after(async () => { await rm(directory, { recursive: true, force: true }); });
