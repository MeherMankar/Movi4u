import test from 'node:test';
import assert from 'node:assert/strict';
import { extractSaveTitle, extractSaveYear, mergeDuduxTitleMetadata } from './saveTitle.mjs';

test('parses Dudux release titles with a year instead of rejecting them as provider IDs', () => {
  const raw = 'ENE.Repeat.2026.2160p.NF.WEB-DL.DUAL.DDP5.1.H.265-DUDU';
  assert.deepEqual(extractSaveTitle(raw), { title: 'ENE Repeat 2026', isSeries: false });
  assert.equal(extractSaveYear(raw), 2026);
});

test('still rejects opaque provider IDs as title candidates', () => {
  assert.equal(extractSaveTitle('khxzx4bm6ub1ecj'), null);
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
