import test from 'node:test';
import assert from 'node:assert/strict';
import { createMiniAppWatchUrl } from './watchUrl.mjs';

test('builds player links with the app TMDB parameter and metadata', () => {
  const watchUrl = createMiniAppWatchUrl('https://movi4u.example/', {
    mediaType: 'movie',
    tmdbId: 181928,
    title: 'Shadow',
    posterPath: 'https://image.tmdb.org/t/p/w500/poster.jpg',
    releaseYear: 2013,
  });
  const url = new URL(watchUrl);

  assert.equal(url.searchParams.get('id'), '181928');
  assert.equal(url.searchParams.has('tmdb'), false);
  assert.equal(url.searchParams.get('title'), 'Shadow');
  assert.equal(url.searchParams.get('poster'), 'https://image.tmdb.org/t/p/w500/poster.jpg');
  assert.equal(url.searchParams.get('year'), '2013');
});

test('does not build a watch link without a TMDB ID', () => {
  assert.equal(createMiniAppWatchUrl('https://movi4u.example/', { title: 'Shadow' }), null);
});
