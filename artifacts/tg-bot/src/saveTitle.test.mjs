import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSaveTitleCandidates,
  extractSaveTitle,
  extractSaveYear,
  mergeDuduxTitleMetadata,
  saveTitleFromUrl,
} from './saveTitle.mjs';

test('parses Dudux release titles with a year instead of rejecting them as provider IDs', () => {
  const raw = 'ENE.Repeat.2026.2160p.NF.WEB-DL.DUAL.DDP5.1.H.265-DUDU';
  assert.deepEqual(extractSaveTitle(raw), { title: 'ENE Repeat 2026', isSeries: false });
  assert.equal(extractSaveYear(raw), 2026);
});

test('still rejects opaque provider IDs as title candidates', () => {
  assert.equal(extractSaveTitle('khxzx4bm6ub1ecj'), null);
});

test('extracts a title and year from an index-page URL slug but ignores opaque provider paths', () => {
  const slug = saveTitleFromUrl(
    'https://new19.hdhub4u.cl/ramayana-2026-hindi-webrip-full-movie/',
  );
  assert.equal(slug, 'ramayana 2026 hindi webrip full movie');
  assert.deepEqual(extractSaveTitle(slug), { title: 'ramayana 2026', isSeries: false });
  assert.equal(extractSaveYear(slug), 2026);
  assert.equal(saveTitleFromUrl('https://hubcloud.mov/box/khxzx4bm6ub1ecj'), null);
});

test('uses bypass titles before the URL slug as a fallback candidate', () => {
  const candidates = buildSaveTitleCandidates(
    'https://example.com/wrong-slug-title/',
    {
      fileName: 'Correct.Title.2026.1080p.mkv',
      title: 'Correct Title',
      links: [{ fileName: 'Mirror.Title.2026.mkv', name: 'Mirror Title' }],
    },
  );
  assert.deepEqual(candidates, [
    'Correct.Title.2026.1080p.mkv',
    'Correct Title',
    'Mirror.Title.2026.mkv',
    'Mirror Title',
    'wrong slug title',
  ]);
});

test('preserves Dudux title metadata when another bypass service resolves the links', () => {
  assert.deepEqual(
    mergeDuduxTitleMetadata(
      { success: true, service: 'fzbypass', title: 'FSL Server' },
      { success: false, title: 'ENE.Repeat.2026.2160p.NF.WEB-DL.DUAL.DDP5.1.H.265-DUDU' },
    ),
    {
      success: true,
      service: 'fzbypass',
      title: 'ENE.Repeat.2026.2160p.NF.WEB-DL.DUAL.DDP5.1.H.265-DUDU',
      fileName: 'ENE.Repeat.2026.2160p.NF.WEB-DL.DUAL.DDP5.1.H.265-DUDU',
    },
  );
});
