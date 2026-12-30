export function createMiniAppWatchUrl(baseUrl, media) {
  if (!baseUrl || !media?.tmdbId) return null;

  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }

  url.searchParams.set('type', media.mediaType === 'tv' ? 'tv' : 'movie');
  url.searchParams.set('id', String(media.tmdbId));
  url.searchParams.delete('tmdb');
  if (media.title) url.searchParams.set('title', media.title);
  if (media.posterPath) url.searchParams.set('poster', media.posterPath);
  if (media.releaseYear) url.searchParams.set('year', String(media.releaseYear));
  return url.toString();
}
