import { Bot, InputFile } from 'grammy';
import { run } from '@grammyjs/runner';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { parsePrivateMessageLink, videoExtensionFor } from './importSupport.mjs';
import { parseFileName } from './fileParser.mjs';
import { makeSignedCallback, parseSignedCallback, verifyCallbackPayload } from './callbackSecurity.mjs';
import {
  registerChannel,
  upsertMediaItem,
  createMediaItem,
  createMediaSource,
  updateMediaSource,
  createTelegramMedia,
  findByTelegramMessage,
  findMediaSourceByReference,
  getMediaItemByTmdbId,
  getMongoDb,
  getMediaItemById,
  getMediaSourcesByMediaId,
  searchIndexedMedia,
  getIndexedMedia,
  suggestIndexedMedia,
  createIndexingJob,
  updateIndexingJob,
  completeIndexingJob,
  failIndexingJob,
  cancelIndexingJob,
  updateChannelCheckpoint,
  isDuplicateKeyError,
  findExpiredSources,
  getMongoHealth,
  initializeMongoDatabase,
  getAllChannels,
  deleteChannel,
  setChannelEnabled,
  getTelegramGroupSettings,
  upsertTelegramGroupSettings,
  getForceSubscriptionSettings,
  upsertForceSubscriptionSettings,
  upsertMediaPartGroup,
  getMediaPartGroups,
  getTelegramMedia,
  getTelegramBrowseSummary,
  createTelegramSearchSession,
  getTelegramSearchSession,
  deleteTelegramSearchSession,
  updateTelegramSearchSession,
  getIndexingJobs,
  retryIndexingJob,
} from '@workspace/db/mongo';

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TMDB_KEY = process.env.TMDB_API_KEY;
const OWNER_ID = process.env.OWNER_ID ? String(process.env.OWNER_ID) : '';
const BUY_ME_A_COFFEE_URL = process.env.BUY_ME_A_COFFEE_URL || '';
const TMDB_BASE = 'https://api.themoviedb.org/3';
const IMG_BASE = 'https://image.tmdb.org/t/p/w500';
const PLAYER_URL = process.env.PLAYER_URL ||
  process.env.RENDER_EXTERNAL_URL ||
  (() => {
    const d = process.env.REPLIT_DEV_DOMAIN || process.env.REPLIT_DOMAINS?.split(',')[0] || '';
    return d ? `https://${d}/movi4u-app/` : '';
  })();
const MINI_APP_BASE = PLAYER_URL;
const USERBOT_API_ID = Number(process.env.TELEGRAM_API_ID);
const USERBOT_API_HASH = process.env.TELEGRAM_API_HASH || '';
const USERBOT_SESSION = process.env.TELEGRAM_USERBOT_SESSION || '';
const MAX_IMPORTED_VIDEO_BYTES = Number(process.env.MAX_IMPORTED_VIDEO_BYTES || 4 * 1024 ** 3);
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const MOVIE_STORAGE_DIR = process.env.MOVIE_STORAGE_DIR
  ? path.resolve(PROJECT_ROOT, process.env.MOVIE_STORAGE_DIR)
  : path.join(PROJECT_ROOT, 'data', 'movies');
const USERBOT_SESSION_FILE = path.join(MOVIE_STORAGE_DIR, 'telegram-userbot.session');
let userbotClientPromise;
const userbotLoginWaiters = new Map();
const userbotQrLoginCancellers = new Map();
const activeUserbotLogins = new Set();

if (!TOKEN) throw new Error('TELEGRAM_BOT_TOKEN is not set');
if (!TMDB_KEY) console.warn('[Movi4u] TMDB_API_KEY not set — search/providers disabled');

if (process.env.MONGO_URI) {
  try {
    await initializeMongoDatabase();
  } catch (error) {
    console.warn('[Movi4u] MongoDB unavailable — bot will run, but persistence commands may fail:', error?.message || error);
  }
} else if (process.env.ENABLE_TELEGRAM_INDEXER === 'true') {
  throw new Error('MONGO_URI must be set when Telegram indexing is enabled.');
}

// Cache bot username so we don't call getMe() on every group message
let _botUsername = '';
async function getBotUsername() {
  if (_botUsername) return _botUsername;
  try { const me = await bot.api.getMe(); _botUsername = me.username || ''; } catch (_) {}
  return _botUsername;
}

// ── Keep-alive ping (for Render free tier) ───────────────────────────────────
// The API server handles /health — bot does not start its own HTTP server.
const SELF_URL = process.env.RENDER_EXTERNAL_URL
  ? `${process.env.RENDER_EXTERNAL_URL}/health`
  : null;

if (SELF_URL) {
  setInterval(() => {
    fetch(SELF_URL, { signal: AbortSignal.timeout(10000) })
      .then(() => console.log('[KeepAlive] Ping sent'))
      .catch((err) => console.warn('[KeepAlive] Ping failed:', err.message));
  }, 14 * 60 * 1000);
  console.log(`[KeepAlive] Self-ping enabled → ${SELF_URL}`);
}

// ── Global error guards ──────────────────────────────────────────────────────
process.on('unhandledRejection', (err) => console.error('[UnhandledRejection]', err?.message || err));
process.on('uncaughtException',  (err) => console.error('[UncaughtException]',  err?.message || err));

// ── In-memory cache (5 min TTL) ─────────────────────────────────────────────
const _cache = new Map();
function cacheGet(key) {
  const e = _cache.get(key);
  if (e && Date.now() - e.ts < 5 * 60 * 1000) return e.val;
  _cache.delete(key);
  return null;
}
function cacheSet(key, val) { _cache.set(key, { val, ts: Date.now() }); }

// ── Group search store: query → results (for regenerate button) ──────────────
// Key: `grp_${chatId}_${msgId}` | expires naturally when message is deleted
const _groupSearch = new Map(); // key → { query }
const _titleRequests = new Map();
const searchSessions = new Map();

function callbackContext(ctx) {
  return { botToken: TOKEN, chatId: String(ctx.chat?.id || ''), userId: String(ctx.from?.id || '') };
}

function signed(prefix, payload, ctx) {
  return makeSignedCallback(prefix, payload, callbackContext(ctx));
}

function validSigned(data, prefix, ctx) {
  const parsed = parseSignedCallback(data, prefix);
  if (!parsed) return null;
  return verifyCallbackPayload(parsed.token, parsed.payload, callbackContext(ctx)) ? parsed.payload : null;
}

async function createSearchSession(ctx, query, filters = {}) {
  const id = randomUUID().replace(/-/g, '').slice(0, 10);
  const session = {
    chatId: String(ctx.chat?.id || ''),
    userId: String(ctx.from?.id || ''),
    query: String(query || '').trim().slice(0, 120),
    filters,
    expiresAt: Date.now() + 10 * 60 * 1000,
  };
  searchSessions.set(id, session);
  await createTelegramSearchSession({ sessionId: id, ...session, expiresAt: new Date(session.expiresAt) }).catch(() => null);
  return id;
}

async function getSearchSession(id, ctx) {
  let session = searchSessions.get(id);
  if (!session) session = await getTelegramSearchSession(id).catch(() => null);
  if (!session) return null;
  const expiresAt = session.expiresAt instanceof Date ? session.expiresAt.getTime() : Number(session.expiresAt) || Date.parse(session.expiresAt) || 0;
  if (expiresAt < Date.now()) {
    searchSessions.delete(id);
    return null;
  }
  if (session.chatId !== String(ctx.chat?.id || '') || session.userId !== String(ctx.from?.id || '')) return null;
  return session;
}

// ── IMDB free search (no API key) ────────────────────────────────────────────
// Uses IMDB's undocumented suggestion API — same source as the search bar on imdb.com
async function imdbSearch(query) {
  const raw = query.toLowerCase().trim();
  if (!raw || raw.length < 1) return [];
  const letter = raw[0]; // extract BEFORE encoding — encoding turns é→%C3%A9, so letter would be '%'
  const q = encodeURIComponent(raw);
  const url = `https://v2.sg.media-imdb.com/suggests/${letter}/${q}.json`;
  const key = `imdb_suggest:${q}`;
  const cached = cacheGet(key);
  if (cached) return cached;
  try {
    const res = await fetch(url, {
      headers: { 'Accept': 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    const text = await res.text();
    // Response is JSONP: imdb$inception({d:[...], q:'...', v:1})
    const match = text.match(/\((\{.+\})\)$/s);
    if (!match) return [];
    const data = JSON.parse(match[1]);
    const results = (data.d || []).filter(r => r.id?.startsWith('tt'));
    cacheSet(key, results);
    return results;
  } catch (err) {
    console.warn('[imdbSearch]', err?.message);
    return [];
  }
}

// Build keyboard from IMDB suggestion results
// Each row: [{ text: '🎬 Title (year)', callback_data: 'imdb_movie_tt...' }]
// filterType: 'all' | 'movie' | 'series'
function buildImdbKeyboard(results, filterType = 'all') {
  const rows = [];
  for (const r of results) {
    if (!r.id || !r.l) continue;
    const qt = (r.q || '').toLowerCase();
    const isTV = qt.includes('series') || qt.includes('mini');
    // 'feature' = movie, 'tv series' = series, 'tv mini-series' = series
    if (filterType === 'movie' && isTV) continue;
    if (filterType === 'series' && !isTV) continue;
    const mediaType = isTV ? 'tv' : 'movie';
    const icon = isTV ? '📺' : '🎬';
    const year = r.y ? ` (${r.y})` : '';
    const cbData = `imdb_${mediaType}_${r.id}`;
    if (cbData.length > 64) continue; // Telegram callback data limit
    rows.push([{ text: `${icon} ${r.l}${year}`.substring(0, 60), callback_data: cbData }]);
    if (rows.length >= 8) break;
  }

  function buildIndexedKeyboard(items) {
    const rows = [];
    for (const item of items) {
      const id = String(item.id || '');
      if (!id) continue;
      const year = item.releaseYear ? ` (${item.releaseYear})` : '';
      rows.push([{
        text: `🎬 ${String(item.title || 'Untitled').slice(0, 52)}${year}`,
        callback_data: `indexed_${id}`,
      }]);
    }
    return rows.length ? rows : null;
  }

  function buildSignedIndexedKeyboard(items, ctx) {
    const rows = [];
    for (const item of items) {
      const id = String(item.id || '');
      if (!id) continue;
      const year = item.releaseYear ? ` (${item.releaseYear})` : '';
      rows.push([{
        text: `🎬 ${String(item.title || 'Untitled').slice(0, 52)}${year}`,
        callback_data: signed('idx', id, ctx),
      }]);
    }
    return rows.length ? rows : null;
  }
  return rows.length ? rows : null;
}

// ── TMDB helpers ─────────────────────────────────────────────────────────────
async function tmdb(path, params = {}) {
  if (!TMDB_KEY) throw new Error('TMDB_API_KEY is not set');
  const url = new URL(`${TMDB_BASE}${path}`);
  url.searchParams.set('api_key', TMDB_KEY);
  url.searchParams.set('language', 'en-US');
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  const cacheKey = url.toString();
  const cached = cacheGet(cacheKey);
  if (cached) return cached;
  const res = await fetch(url.toString(), { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`TMDB ${res.status}: ${res.statusText}`);
  const data = await res.json();
  cacheSet(cacheKey, data);

  return data;
}

// ── Cinemeta helper (free, no API key) ───────────────────────────────────────
// Enriches movie/series data with cast, ratings, and overview from Stremio's
// free metadata catalogue. Used to reduce TMDB API calls.
async function cinemeta(type, imdbId) {
  if (!imdbId) return null;
  const cineType = type === 'movie' ? 'movie' : 'series';
  const key = `cinemeta:${cineType}:${imdbId}`;
  const cached = cacheGet(key);
  if (cached !== null && cached !== undefined) return cached;
  try {
    const res = await fetch(
      `https://v3-cinemeta.strem.io/meta/${cineType}/${imdbId}.json`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) { cacheSet(key, null); return null; }
    const data = await res.json();
    const meta = data?.meta || null;
    cacheSet(key, meta);
    return meta;
  } catch {
    cacheSet(key, null);
    return null;
  }
}

function stars(vote) {
  const rounded = Math.round(vote / 2);
  return '⭐'.repeat(Math.min(Math.max(rounded, 0), 5)) || '—';
}
function genreNames(genres) {
  return genres?.length ? genres.map(g => g.name).join(', ') : 'N/A';
}
function h(text) {
  if (text == null) return '';
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function truncate(text, max = 700) {
  if (!text) return '';
  return text.length > max ? text.substring(0, max) + '…' : text;
}

// ── Watch button builder (no paid providers — free watch only) ────────────────
// infoUrl: IMDB or TMDB page link for the bottom row
function buildWatchButtons(mediaType, title, trailerUrl, infoUrl, { imdbId = '', poster = '', year = '', overview = '' } = {}) {
  const buttons = [];
  const appParams = new URLSearchParams({
    type: mediaType, title,
    ...(year     && { year }),
    ...(poster   && { poster }),
    ...(imdbId   && { imdb: imdbId }),
    ...(overview && { overview: overview.slice(0, 150) }),
  });
  const appUrl = `${MINI_APP_BASE}?${appParams.toString()}`;
  buttons.push([{ text: '▶️  Watch Free — No Ads', url: appUrl }]);

  const bottomRow = [];
  if (trailerUrl) bottomRow.push({ text: '🎞 Trailer', url: trailerUrl });
  if (infoUrl) {
    const label = infoUrl.includes('imdb.com') ? 'ℹ️ IMDB' : 'ℹ️ TMDB';
    bottomRow.push({ text: label, url: infoUrl });
  }
  if (BUY_ME_A_COFFEE_URL) bottomRow.push({ text: '☕ Support', url: BUY_ME_A_COFFEE_URL });
  if (bottomRow.length) buttons.push(bottomRow);
  return buttons;
}

// ── Shared detail senders (called from DM callbacks AND group→private deeplinks) ──
async function sendMovieDetail(chatId, imdbId) {
  const waitMsg = await safeSend(chatId, '⏳ Fetching movie details...');
  try {
    const cineMeta = await cinemeta('movie', imdbId);
    if (!cineMeta) throw new Error('No Cinemeta data');
    const title = cineMeta.name || 'Unknown';
    const year  = String(cineMeta.releaseInfo || '').slice(0, 4);
    const trailerUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(title + ' ' + year + ' official trailer')}`;
    const imdbUrl = `https://www.imdb.com/title/${imdbId}`;
    const text = buildMovieMessage(null, cineMeta);
    const keyboard = buildWatchButtons('movie', title, trailerUrl, imdbUrl, {
      imdbId, poster: cineMeta.poster || '', year, overview: cineMeta.description || '',
    });
    try { await bot.api.deleteMessage(chatId, waitMsg?.message_id); } catch (_) {}
    if (cineMeta.poster) await safePhoto(chatId, cineMeta.poster, text, { reply_markup: { inline_keyboard: keyboard } });
    else await safeSend(chatId, text, { reply_markup: { inline_keyboard: keyboard } });
  } catch (err) {
    console.error('sendMovieDetail error:', err?.message);
    await safeEdit(chatId, waitMsg?.message_id, '⚠️ Could not load movie details. Please try again.');
  }
}

async function sendTvDetail(chatId, imdbId) {
  const waitMsg = await safeSend(chatId, '⏳ Fetching series details...');
  try {
    const cineMeta = await cinemeta('series', imdbId);
    if (!cineMeta) throw new Error('No Cinemeta data');
    const title = cineMeta.name || 'Unknown';
    const year  = String(cineMeta.releaseInfo || '').slice(0, 4);
    const trailerUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(title + ' ' + year + ' official trailer')}`;
    const imdbUrl = `https://www.imdb.com/title/${imdbId}`;
    const text = buildSeriesMessage(null, cineMeta);
    const keyboard = buildWatchButtons('tv', title, trailerUrl, imdbUrl, {
      imdbId, poster: cineMeta.poster || '', year, overview: cineMeta.description || '',
    });
    try { await bot.api.deleteMessage(chatId, waitMsg?.message_id); } catch (_) {}
    if (cineMeta.poster) await safePhoto(chatId, cineMeta.poster, text, { reply_markup: { inline_keyboard: keyboard } });
    else await safeSend(chatId, text, { reply_markup: { inline_keyboard: keyboard } });
  } catch (err) {
    console.error('sendTvDetail error:', err?.message);
    await safeEdit(chatId, waitMsg?.message_id, '⚠️ Could not load series details. Please try again.');
  }

  async function sendIndexedMediaDetail(chatId, mediaId) {
    const waitMsg = await safeSend(chatId, '⏳ Loading indexed title...');
    try {
      const item = await getMediaItemById(String(mediaId));
      if (!item) {
        await safeEdit(chatId, waitMsg?.message_id, '❌ Indexed title not found.');
        return;
      }
      const sources = await getMediaSourcesByMediaId(String(item.id));
      const title = String(item.title || 'Untitled');
      const year = item.releaseYear ? String(item.releaseYear) : '';
      const category = item.mediaType === 'tv' ? 'Series' : 'Movie';
      const overview = typeof item.metadata?.overview === 'string' ? item.metadata.overview : '';
      const text =
        `<b>${h(title)}</b>\n` +
        `${category}${year ? ` · ${h(year)}` : ''}\n` +
        `${sources.length} available source${sources.length === 1 ? '' : 's'}\n\n` +
        (overview ? `${h(overview).slice(0, 500)}\n\n` : '') +
        `Open Movi4u to play this title.`;
      const watchUrl = new URL(MINI_APP_BASE);
      watchUrl.searchParams.set('type', item.mediaType === 'tv' ? 'tv' : 'movie');
      watchUrl.searchParams.set('title', title);
      watchUrl.searchParams.set('mediaId', String(item.id));
      if (item.tmdbId) watchUrl.searchParams.set('id', String(item.tmdbId));
      if (item.releaseYear) watchUrl.searchParams.set('year', String(item.releaseYear));
      if (overview) watchUrl.searchParams.set('overview', overview.slice(0, 150));
      try { await bot.api.deleteMessage(chatId, waitMsg?.message_id); } catch (_) {}
      await safeSend(chatId, text, {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: '▶️ Open in Movi4u', url: watchUrl.toString() }]],
        },
      });
    } catch (error) {
      console.error('sendIndexedMediaDetail error:', error?.message || error);
      await safeEdit(chatId, waitMsg?.message_id, '⚠️ Could not load indexed title.');
    }
  }
}

async function sendTmdbMovieDetail(chatId, tmdbId) {
  const waitMsg = await safeSend(chatId, '⏳ Fetching movie details...');
  try {
    const movie = await tmdb(`/movie/${tmdbId}`);
    const imdbId = movie.imdb_id || '';
    const cineMeta = await cinemeta('movie', imdbId);
    const title = movie.title || movie.original_title;
    const year  = movie.release_date?.slice(0, 4) || '';
    const trailerUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(title + ' ' + year + ' official trailer')}`;
    const infoUrl = imdbId ? `https://www.imdb.com/title/${imdbId}` : `https://www.themoviedb.org/movie/${tmdbId}`;
    const text = buildMovieMessage(movie, cineMeta);
    const keyboard = buildWatchButtons('movie', title, trailerUrl, infoUrl, {
      imdbId, poster: movie.poster_path || '', year, overview: cineMeta?.description || movie.overview || '',
    });
    try { await bot.api.deleteMessage(chatId, waitMsg?.message_id); } catch (_) {}
    const imgUrl = movie.poster_path ? `${IMG_BASE}${movie.poster_path}` : null;
    if (imgUrl) await safePhoto(chatId, imgUrl, text, { reply_markup: { inline_keyboard: keyboard } });
    else await safeSend(chatId, text, { reply_markup: { inline_keyboard: keyboard } });
  } catch (err) {
    console.error('sendTmdbMovieDetail error:', err?.message);
    await safeEdit(chatId, waitMsg?.message_id, '⚠️ Could not load movie details. Please try again.');
  }
}

async function sendTmdbTvDetail(chatId, tmdbId) {
  const waitMsg = await safeSend(chatId, '⏳ Fetching series details...');
  try {
    const [series, externalIds] = await Promise.all([tmdb(`/tv/${tmdbId}`), tmdb(`/tv/${tmdbId}/external_ids`)]);
    const imdbId = externalIds?.imdb_id || '';
    const cineMeta = await cinemeta('series', imdbId);
    const title = series.name || series.original_name;
    const year  = series.first_air_date?.slice(0, 4) || '';
    const trailerUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(title + ' ' + year + ' official trailer')}`;
    const infoUrl = imdbId ? `https://www.imdb.com/title/${imdbId}` : `https://www.themoviedb.org/tv/${tmdbId}`;
    const text = buildSeriesMessage(series, cineMeta);
    const keyboard = buildWatchButtons('tv', title, trailerUrl, infoUrl, {
      imdbId, poster: series.poster_path || '', year, overview: cineMeta?.description || series.overview || '',
    });
    try { await bot.api.deleteMessage(chatId, waitMsg?.message_id); } catch (_) {}
    const imgUrl = series.poster_path ? `${IMG_BASE}${series.poster_path}` : null;
    if (imgUrl) await safePhoto(chatId, imgUrl, text, { reply_markup: { inline_keyboard: keyboard } });
    else await safeSend(chatId, text, { reply_markup: { inline_keyboard: keyboard } });
  } catch (err) {
    console.error('sendTmdbTvDetail error:', err?.message);
    await safeEdit(chatId, waitMsg?.message_id, '⚠️ Could not load series details. Please try again.');
  }
}

// ── Message builders ──────────────────────────────────────────────────────────
// m = TMDB movie data (may be null for IMDB-sourced results)
// cineMeta = Cinemeta metadata (free, no API key)
function buildMovieMessage(m, cineMeta) {
  const title    = m?.title || m?.original_title || cineMeta?.name || 'Unknown';
  const year     = m?.release_date?.slice(0, 4) || String(cineMeta?.releaseInfo || '').slice(0, 4);
  const runtime  = m?.runtime
    ? `${Math.floor(m.runtime / 60)}h ${m.runtime % 60}m`
    : (cineMeta?.runtime || 'N/A');
  const ratingNum = cineMeta?.imdbRating
    ? parseFloat(cineMeta.imdbRating)
    : (m?.vote_average || 0);
  const ratingStr = ratingNum ? `${ratingNum.toFixed(1)}/10 ${stars(ratingNum)}` : 'N/A';
  const director  = cineMeta?.director?.slice(0, 2).join(', ') || '';
  const cast      = cineMeta?.cast?.slice(0, 3).join(', ') || '';
  const overview  = truncate(cineMeta?.description || m?.overview || 'No overview available.', 200);
  const genres    = cineMeta?.genres?.length
    ? cineMeta.genres.slice(0, 3).join(', ')
    : genreNames(m?.genres);

  let msg = `🎬 <b>${h(title)}</b>`;
  if (m?.original_title && m.original_title !== m.title) msg += ` <i>(${h(m.original_title)})</i>`;
  if (year) msg += ` <i>(${year})</i>`;
  msg += '\n';
  if (m?.tagline) msg += `<i>${h(m.tagline)}</i>\n`;
  msg += '\n';
  msg += `⭐ <b>${h(ratingStr)}</b>  ⏱ ${h(runtime)}  🎭 ${h(genres)}\n`;
  if (director) msg += `🎬 ${h(director)}`;
  if (cast)     msg += `  ·  👥 ${h(cast)}`;
  if (director || cast) msg += '\n';
  msg += `\n📝 <i>${h(overview)}</i>`;
  return msg;
}

// s = TMDB series data (may be null for IMDB-sourced results)
function buildSeriesMessage(s, cineMeta) {
  const title   = s?.name || s?.original_name || cineMeta?.name || 'Unknown';
  const year    = s?.first_air_date?.slice(0, 4) || String(cineMeta?.releaseInfo || '').slice(0, 4);
  const seasons = s?.number_of_seasons ? `${s.number_of_seasons}S` : '';
  const eps     = s?.number_of_episodes ? `${s.number_of_episodes} eps` : '';
  const ratingNum = cineMeta?.imdbRating
    ? parseFloat(cineMeta.imdbRating)
    : (s?.vote_average || 0);
  const ratingStr = ratingNum ? `${ratingNum.toFixed(1)}/10 ${stars(ratingNum)}` : 'N/A';
  const creator = cineMeta?.director?.slice(0, 2).join(', ')
                || s?.created_by?.slice(0, 2).map(c => c?.name).filter(Boolean).join(', ') || '';
  const cast    = cineMeta?.cast?.slice(0, 3).join(', ') || '';
  const overview = truncate(cineMeta?.description || s?.overview || 'No overview available.', 200);
  const genres   = cineMeta?.genres?.length
    ? cineMeta.genres.slice(0, 3).join(', ')
    : genreNames(s?.genres);

  let msg = `📺 <b>${h(title)}</b>`;
  if (s?.original_name && s.original_name !== s.name) msg += ` <i>(${h(s.original_name)})</i>`;
  if (year) msg += ` <i>(${year})</i>`;
  msg += '\n';
  if (s?.tagline) msg += `<i>${h(s.tagline)}</i>\n`;
  msg += '\n';
  const meta = [seasons, eps, s?.status].filter(Boolean).join('  ·  ');
  msg += `⭐ <b>${h(ratingStr)}</b>`;
  if (meta) msg += `  📦 ${h(meta)}`;
  msg += `  🎭 ${h(genres)}\n`;
  if (creator) msg += `✍️ ${h(creator)}`;
  if (cast)    msg += `  ·  👥 ${h(cast)}`;
  if (creator || cast) msg += '\n';
  msg += `\n📝 <i>${h(overview)}</i>`;
  return msg;
}

// ── Keyboard builders ─────────────────────────────────────────────────────────
function buildResultKeyboard(results, type) {
  if (!results || results.length === 0) return null;
  return results.slice(0, 8).map(item => {
    const title = type === 'movie' ? (item.title || item.original_title) : (item.name || item.title);
    const date = type === 'movie' ? item.release_date : item.first_air_date;
    const year = date ? `(${date.substring(0, 4)})` : '';
    const rating = item.vote_average ? `⭐ ${item.vote_average.toFixed(1)}` : '';
    return [{ text: `${title} ${year} ${rating}`.trim().substring(0, 60), callback_data: `${type}_${item.id}` }];
  });
}

function buildMultiResultKeyboard(results) {
  if (!results || results.length === 0) return null;
  return results.slice(0, 10).map(item => {
    const title = item.media_type === 'movie' ? (item.title || item.original_title) : (item.name || item.original_name);
    const date = item.media_type === 'movie' ? item.release_date : item.first_air_date;
    const year = date ? `(${date.substring(0, 4)})` : '';
    const icon = item.media_type === 'movie' ? '🎬' : '📺';
    const rating = item.vote_average ? `⭐ ${item.vote_average.toFixed(1)}` : '';
    return [{ text: `${icon} ${title} ${year} ${rating}`.trim().substring(0, 60), callback_data: `${item.media_type}_${item.id}` }];
  });
}

// ── Bot init ─────────────────────────────────────────────────────────────────
const bot = new Bot(TOKEN);

bot.use(async (ctx, next) => {
  const text = ctx.message?.text;
  const userId = String(ctx.from?.id);
  const loginWaiter = userbotLoginWaiters.get(userId);
  if (typeof text === 'string' && loginWaiter && ctx.chat?.type === 'private' &&
      String(ctx.chat.id) === OWNER_ID) {
    try {
      await ctx.deleteMessage();
    } catch (error) {
      console.error('[userbot login message delete]', error?.message || error);
      loginWaiter.reject(new Error('Could not delete the login message. Sign-in was stopped to protect your credentials.'));
      return;
    }
    if (text.trim().toLowerCase() === '/cancel') {
      loginWaiter.reject(new Error('Sign-in canceled.'));
      return;
    }
    loginWaiter.resolve(text);
    return;
  }
  await next();
});

async function readUserbotSession() {
  if (USERBOT_SESSION) return USERBOT_SESSION;
  try {
    return (await readFile(USERBOT_SESSION_FILE, 'utf8')).trim();
  } catch (error) {
    if (error?.code === 'ENOENT') return '';
    throw error;
  }
}

async function getUserbotClient() {
  if (!Number.isSafeInteger(USERBOT_API_ID) || USERBOT_API_ID <= 0 ||
      !USERBOT_API_HASH) {
    throw new Error('Set TELEGRAM_API_ID and TELEGRAM_API_HASH, then sign in with /login.');
  }
  if (activeUserbotLogins.has(OWNER_ID)) {
    throw new Error('Userbot sign-in is still in progress. Try the import again when it finishes.');
  }
  if (!userbotClientPromise) {
    userbotClientPromise = (async () => {
      const session = await readUserbotSession();
      if (!session) throw new Error('Sign in to your Telegram account first with /login.');
      const client = new TelegramClient(new StringSession(session), USERBOT_API_ID, USERBOT_API_HASH, {
        connectionRetries: 5,
      });
      try {
        await client.connect();
        await client.getMe();
        return client;
      } catch (error) {
        await client.disconnect().catch((disconnectError) => {
          console.warn('[userbot connection cleanup]', disconnectError?.message || disconnectError);
        });
        throw error;
      }
    })().catch((error) => {
      userbotClientPromise = undefined;
      throw error;
    });
  }
  return userbotClientPromise;
}

function waitForUserbotLoginReply(userId, chatId, prompt) {
  return new Promise((resolve, reject) => {
    const key = String(userId);
    const timeout = setTimeout(() => {
      userbotLoginWaiters.delete(key);
      reject(new Error('Sign-in timed out. Start again with /login.'));
    }, 5 * 60 * 1000);
    timeout.unref?.();

    userbotLoginWaiters.set(key, {
      resolve(value) {
        clearTimeout(timeout);
        userbotLoginWaiters.delete(key);
        resolve(value);
      },
      reject(error) {
        clearTimeout(timeout);
        userbotLoginWaiters.delete(key);
        reject(error);
      },
    });

    bot.api.sendMessage(chatId, `${prompt}\nSend /cancel to stop sign-in.`)
      .catch((error) => userbotLoginWaiters.get(key)?.reject(error));
  });
}

async function runUserbotLogin(ctx, { forceSMS = false, qrLogin = false } = {}) {
  const userId = String(ctx.from.id);
  if (!Number.isSafeInteger(USERBOT_API_ID) || USERBOT_API_ID <= 0 || !USERBOT_API_HASH) {
    throw new Error('Set TELEGRAM_API_ID and TELEGRAM_API_HASH before signing in.');
  }
  if (activeUserbotLogins.has(userId)) {
    throw new Error('Sign-in is already in progress. Send the requested value or /cancel.');
  }

  activeUserbotLogins.add(userId);
  let client;
  let qrMessageId;
  let rejectQrCancellation;
  try {
    if (USERBOT_SESSION) throw new Error('Unset TELEGRAM_USERBOT_SESSION to sign in through this chat.');
    if (await readUserbotSession()) throw new Error('A userbot session is already saved. Use /logout first.');
    client = new TelegramClient(new StringSession(''), USERBOT_API_ID, USERBOT_API_HASH, {
      connectionRetries: 5,
    });
    const authParams = {
      password: () => waitForUserbotLoginReply(userId, ctx.chat.id, 'Send your Telegram two-step verification password.'),
      onError: async (error) => {
        const reason = String(error?.errorMessage || error?.message || 'Unknown Telegram error')
          .replace(/[\r\n]+/g, ' ')
          .slice(0, 180);
        console.error('[userbot login]', reason);
        const explanation = reason === 'SEND_CODE_UNAVAILABLE'
          ? 'Telegram has no additional SMS/call delivery method for this number. Start again with /login and check the Telegram service chat on a device already signed in to the account.'
          : `Telegram rejected the sign-in request (${reason}). Check the phone number and API credentials, then try /login again.`;
        await ctx.api.sendMessage(
          ctx.chat.id,
          explanation,
        );
        return true;
      },
    };
    if (qrLogin) {
      const cancellation = new Promise((_, reject) => {
        rejectQrCancellation = reject;
      });
      userbotQrLoginCancellers.set(userId, () => {
        rejectQrCancellation(new Error('AUTH_USER_CANCEL'));
      });
      authParams.qrCode = async ({ token, expires }) => {
        const url = `tg://login?token=${token.toString('base64url')}`;
        const image = await QRCode.toBuffer(url, { type: 'png', width: 320, margin: 2 });
        const ttl = Math.max(1, expires - Math.floor(Date.now() / 1000));
        if (qrMessageId) {
          try {
            await ctx.api.deleteMessage(ctx.chat.id, qrMessageId);
          } catch (error) {
            console.warn('[userbot QR cleanup]', error?.message || error);
          }
        }
        const message = await ctx.api.sendPhoto(
          ctx.chat.id,
          new InputFile(image, 'movi4u-telegram-login.png'),
          {
            caption:
              'Scan this QR from Telegram on a device already signed in to your account: ' +
              `Settings → Devices → Link Desktop Device. It expires in about ${ttl} seconds and refreshes automatically. ` +
              'Do not forward or share it.',
          },
        );
        qrMessageId = message.message_id;
      };
      const startPromise = client.start(authParams);
      await Promise.race([startPromise, cancellation]);
    } else {
      authParams.forceSMS = forceSMS;
      authParams.phoneNumber = () => waitForUserbotLoginReply(
        userId,
        ctx.chat.id,
        'Send your Telegram phone number with country code.',
      );
      authParams.phoneCode = (isCodeViaApp) => waitForUserbotLoginReply(
        userId,
        ctx.chat.id,
        isCodeViaApp
          ? 'Telegram still routes the code to its official app on a signed-in device. Check the Telegram service chat there, then enter the code here. The code is sent by Telegram, not this bot.'
          : 'Telegram selected phone delivery. Check the SMS inbox or call on that number, then enter the code here. The code is sent by Telegram, not this bot.',
      );
      await client.start(authParams);
    }

    const session = client.session.save();
    await mkdir(MOVIE_STORAGE_DIR, { recursive: true });
    const temporaryFile = `${USERBOT_SESSION_FILE}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporaryFile, session, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await rename(temporaryFile, USERBOT_SESSION_FILE);
    } catch (error) {
      await rm(temporaryFile, { force: true });
      throw error;
    }

    userbotClientPromise = Promise.resolve(client);
  } catch (error) {
    if (client) {
      userbotClientPromise = undefined;
      await client.disconnect().catch((disconnectError) => {
        console.warn('[userbot login disconnect]', disconnectError?.message || disconnectError);
      });
    }
    throw error;
  } finally {
    userbotQrLoginCancellers.delete(userId);
    if (qrMessageId) {
      try {
        await ctx.api.deleteMessage(ctx.chat.id, qrMessageId);
      } catch (error) {
        console.warn('[userbot QR cleanup]', error?.message || error);
      }
    }
    activeUserbotLogins.delete(userId);
    userbotLoginWaiters.get(userId)?.reject(new Error('Sign-in ended.'));
  }
}

async function importPrivateChannelVideo(link, titleOverride) {
  const { channelId, messageId } = parsePrivateMessageLink(link);
  const client = await getUserbotClient();
  const channelPeerId = `-100${channelId}`;
  const dialogs = await client.getDialogs({ limit: 1000 });
  const channel = dialogs.find((dialog) => String(dialog.id) === channelPeerId);
  if (!channel?.entity) {
    throw new Error('That private channel is not present in the userbot account accessible chats.');
  }
  const entity = channel.entity;
  const [message] = await client.getMessages(entity, { ids: [messageId] });
  const document = message?.media?.document;
  const extension = videoExtensionFor(document);
  if (!document || !extension) {
    throw new Error('That post does not contain a supported video file.');
  }

  const fileSize = Number(document.size);
  if (!Number.isSafeInteger(fileSize) || fileSize <= 0) {
    throw new Error('Telegram did not provide a valid video file size.');
  }
  if (!Number.isSafeInteger(MAX_IMPORTED_VIDEO_BYTES) || MAX_IMPORTED_VIDEO_BYTES <= 0) {
    throw new Error('MAX_IMPORTED_VIDEO_BYTES must be a positive safe integer.');
  }
  if (fileSize > MAX_IMPORTED_VIDEO_BYTES) {
    throw new Error(`The video is too large (${Math.ceil(fileSize / 1024 ** 3)} GB). The configured limit is ${Math.floor(MAX_IMPORTED_VIDEO_BYTES / 1024 ** 3)} GB.`);
  }

  const filenameAttribute = document.attributes?.find(
    (attribute) => attribute.className === 'DocumentAttributeFilename',
  );
  const originalName = filenameAttribute?.fileName || 'Telegram video';
  const parsedName = parseFileName(originalName);
  const defaultTitle = parsedName.title || path.parse(originalName).name.replace(/[._]+/g, ' ').trim() || 'Imported movie';
  const title = String(titleOverride || defaultTitle).trim().slice(0, 120);
  if (!title) throw new Error('Enter a title for this movie.');
  const source = `telegram:channel:-100${channelId}:${messageId}`;
  const telegramChatId = `-100${channelId}`;
  let mediaItem;
  try {
    mediaItem = await upsertMediaItem({
      mediaType: 'movie',
      title,
      releaseYear: undefined,
      posterPath: null,
      metadata: {
        telegramChatId,
        telegramMessageId: messageId,
        authorizedImport: true,
        quality: parsedName.quality,
        language: parsedName.language,
        season: parsedName.season,
        episode: parsedName.episode,
        category: parsedName.category,
        tags: [parsedName.quality, parsedName.language, parsedName.codec, parsedName.source].filter(Boolean),
      },
    });
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
  }

  let mediaSource = await findMediaSourceByReference('telegram', source);
  if (!mediaSource && mediaItem?.id) {
    try {
      mediaSource = await createMediaSource({
        mediaId: String(mediaItem.id),
        provider: 'telegram',
        sourceType: 'telegram_document',
        sourceReference: source,
        quality: null,
        language: null,
        container: extension,
        mimeType: String(document.mimeType || '').toLowerCase() || null,
        status: 'available',
        supportsRange: true,
        lastCheckedAt: new Date(),
        expiresAt: null,
      });
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      mediaSource = await findMediaSourceByReference('telegram', source);
    }
  }

  if (!(await findByTelegramMessage(telegramChatId, messageId))) {
    try {
      await createTelegramMedia({
        sourceId: mediaSource?.id ? String(mediaSource.id) : null,
        telegramChatId,
        telegramMessageId: messageId,
        fileReference: source,
        fileUniqueId: document.id ? String(document.id) : null,
        fileSize,
        mimeType: String(document.mimeType || '').toLowerCase() || null,
        originalFilename: originalName,
      });
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
    }
  }

  const watchUrl = new URL(MINI_APP_BASE);
  watchUrl.searchParams.set('source', source);
  watchUrl.searchParams.set('title', title);
  watchUrl.searchParams.set('type', 'movie');
  return {
    title,
    watchUrl: watchUrl.toString(),
    size: fileSize,
    container: extension,
    mimeType: String(document.mimeType || '').toLowerCase(),
  };
}

// ── Safe send helpers (use bot.api for fire-and-forget from shared handlers) ──
async function safeSend(chatId, text, opts = {}) {
  try {
    return await bot.api.sendMessage(chatId, text, { parse_mode: 'HTML', ...opts });
  } catch (err) {
    console.error('[safeSend HTML error]', err?.message);
    try {
      return await bot.api.sendMessage(chatId, text.replace(/<[^>]+>/g, ''), { ...opts, parse_mode: undefined });
    } catch (err2) {
      console.error('[safeSend plain error]', err2?.message);
    }
  }
}

async function safeEdit(chatId, messageId, text, opts = {}) {
  if (!messageId) return safeSend(chatId, text, opts);
  try {
    return await bot.api.editMessageText(chatId, messageId, text, { parse_mode: 'HTML', ...opts });
  } catch (err) {
    if (err?.message?.includes('message is not modified')) return;
    console.error('[safeEdit]', err?.message);
    try { return safeSend(chatId, text, opts); } catch (_) {}
  }
}

async function safePhoto(chatId, url, caption, opts = {}) {
  try {
    return await bot.api.sendPhoto(chatId, url, { caption, parse_mode: 'HTML', ...opts });
  } catch (err) {
    console.error('[safePhoto]', err?.message);
    return safeSend(chatId, caption, opts);
  }
}

// ── Shared handlers ────────────────────────────────────────────────────────────
async function handleTrending(chatId) {
  const waitMsg = await safeSend(chatId, '🔥 Loading trending today...');
  try {
    const data = await tmdb('/trending/all/day');
    const items = (data.results || []).filter(r => r.media_type === 'movie' || r.media_type === 'tv');
    const keyboard = buildMultiResultKeyboard(items);
    if (!keyboard) return safeEdit(chatId, waitMsg?.message_id, '❌ No trending data available.');
    await safeEdit(chatId, waitMsg?.message_id, `🔥 <b>Trending Today:</b>\n🎬 = Movie  📺 = Series\n\nTap for details &amp; watch links:`, {
      reply_markup: { inline_keyboard: keyboard }
    });
  } catch (err) {
    console.error('/trending error:', err?.message);
    await safeEdit(chatId, waitMsg?.message_id, '⚠️ Could not load trending. Try again later.');
  }
}

async function handlePopularMovies(chatId) {
  const waitMsg = await safeSend(chatId, '🌟 Loading popular movies...');
  try {
    const data = await tmdb('/movie/popular');
    const keyboard = buildResultKeyboard(data.results, 'movie');
    if (!keyboard) return safeEdit(chatId, waitMsg?.message_id, '❌ Could not load popular movies.');
    await safeEdit(chatId, waitMsg?.message_id, '🌟 <b>Popular Movies Right Now:</b>\n\nTap for details &amp; watch links:', {
      reply_markup: { inline_keyboard: keyboard }
    });
  } catch (err) {
    console.error('/popular error:', err?.message);
    await safeEdit(chatId, waitMsg?.message_id, '⚠️ Could not load popular movies. Try again later.');
  }
}

async function handlePopularSeries(chatId) {
  const waitMsg = await safeSend(chatId, '📡 Loading popular series...');
  try {
    const data = await tmdb('/tv/popular');
    const keyboard = buildResultKeyboard(data.results, 'tv');
    if (!keyboard) return safeEdit(chatId, waitMsg?.message_id, '❌ Could not load popular series.');
    await safeEdit(chatId, waitMsg?.message_id, '📡 <b>Popular Web Series Right Now:</b>\n\nTap for details &amp; watch links:', {
      reply_markup: { inline_keyboard: keyboard }
    });
  } catch (err) {
    console.error('/popular_series error:', err?.message);
    await safeEdit(chatId, waitMsg?.message_id, '⚠️ Could not load popular series. Try again later.');
  }
}

async function handleGenres(chatId) {
  const waitMsg = await safeSend(chatId, '🎭 Loading genres...');
  try {
    const [movieGenres, tvGenres] = await Promise.all([
      tmdb('/genre/movie/list'),
      tmdb('/genre/tv/list'),
    ]);
    const movieKeys = (movieGenres.genres || []).slice(0, 8).map(g => ([{
      text: `🎬 ${g.name}`, callback_data: `genre_movie_${g.id}_${encodeURIComponent(g.name)}`,
    }]));
    const tvKeys = (tvGenres.genres || []).slice(0, 8).map(g => ([{
      text: `📺 ${g.name}`, callback_data: `genre_tv_${g.id}_${encodeURIComponent(g.name)}`,
    }]));
    await safeEdit(chatId, waitMsg?.message_id,
      '🎭 <b>Browse by Genre:</b>\n🎬 = Movie genre  📺 = Series genre\n\nTap to see top picks:', {
      reply_markup: { inline_keyboard: [...movieKeys, ...tvKeys] }
    });
  } catch (err) {
    console.error('/genres error:', err?.message);
    await safeEdit(chatId, waitMsg?.message_id, '⚠️ Could not load genres. Try again later.');
  }
}

async function handleRandom(chatId) {
  const waitMsg = await safeSend(chatId, '🎲 Picking something for you...');
  try {
    const page = 1 + Math.floor(Math.random() * 20);
    const mediaType = Math.random() < 0.5 ? 'movie' : 'tv';
    const data = await tmdb(`/discover/${mediaType}`, {
      sort_by: 'popularity.desc',
      page,
      'vote_count.gte': 50,
    });
    const items = (data.results || []).filter(item => item.poster_path);
    if (!items.length) throw new Error('No recommendations');
    const item = items[Math.floor(Math.random() * items.length)];
    if (mediaType === 'movie') await sendTmdbMovieDetail(chatId, String(item.id));
    else await sendTmdbTvDetail(chatId, String(item.id));
    try { await bot.api.deleteMessage(chatId, waitMsg?.message_id); } catch (_) {}
  } catch (err) {
    console.error('/random error:', err?.message);
    await safeEdit(chatId, waitMsg?.message_id, '⚠️ Could not pick a title. Try again later.');
  }
}

// ── Commands ──────────────────────────────────────────────────────────────────
bot.command('start', async (ctx) => {
  const param = ctx.match?.trim();
  const userId = ctx.from?.id;
  const name   = h(ctx.from?.first_name || 'there');

  if (param?.startsWith('indexed_')) {
    await sendIndexedMediaDetail(userId, param.slice('indexed_'.length));
    return;
  }

  await ctx.reply(
    `🎬 <b>Hey ${name}, welcome to Movi4u!</b>\n\n` +
    `This bot is for authorized movie/series indexing and opening the Movi4u website.\n\n` +
    `Use /help for owner indexing commands or /web to open the website.`,
    {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: '🌐 Open Movi4u', url: MINI_APP_BASE }]],
      },
    }
  );
});

bot.command('help', async (ctx) => {
  await ctx.reply(
    `🎬 <b>Movi4u — Help</b>\n\n` +
    `/web — Open Movi4u in a browser\n\n` +
    `/scan, /sync — Start an incremental background scan\n` +
    `/scanstatus — Show scan progress\n` +
    `/stopscan — Stop the active scan\n\n` +
    `${OWNER_ID ? '/login [qr|sms] — Connect your Telegram account (owner only)\n/logout — Disconnect the userbot account\n/save &lt;url&gt; [movie|tv] [quality] [lang] — Bypass a link &amp; add it to the library\n/addmovie &lt;private post link&gt; | &lt;title&gt; — Add an authorized video reference\n/import &lt;private post link&gt; | &lt;title&gt; — Legacy import alias\n/channels — List accessible and registered chats (owner)\n/addchannel -1001234567890 — Register a channel (owner)\n/removechannel -1001234567890 — Remove a registered channel (owner)\n\n' : ''}` +
    `<i>Public bot interaction is limited to website access and owner indexing workflows.</i>`,
    { parse_mode: 'HTML' }
  );
});

bot.command('login', async (ctx) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat.type !== 'private') {
    return ctx.reply('This command is only available to the configured bot owner in a private chat.');
  }

  const loginOption = ctx.match?.trim().toLowerCase() || '';
  if (loginOption && !['qr', 'sms'].includes(loginOption)) {
    return ctx.reply('Use /login for phone-code sign-in, /login qr to scan with an already signed-in Telegram app, or /login sms to request phone fallback.');
  }
  const qrLogin = loginOption === 'qr';
  const forceSMS = loginOption === 'sms';

  await ctx.reply(
    qrLogin
      ? '🔐 I will show a sign-in QR. Scan it only with your own Telegram app on a device already signed in to the account. You may still be asked for your 2-step password.'
      : '🔐 Telegram sign-in will ask for your phone number, login code, and 2-step password if enabled. ' +
        (forceSMS ? 'I will request SMS/call fallback if Telegram allows it. ' : 'Telegram will choose the available code delivery method. ') +
        'Send each value only in this private chat; I will delete each reply after receiving it.',
  );
  try {
    await runUserbotLogin(ctx, { forceSMS, qrLogin });
    await ctx.reply('✅ Telegram account connected. You can now use /import.');
  } catch (error) {
    console.error('[userbot login]', error?.message || error);
    const message = error?.message === 'AUTH_USER_CANCEL'
      ? 'Sign-in stopped. Check the previous message, correct the issue, then try /login again.'
      : `Sign-in failed: ${error?.message || 'Unknown error'}`;
    await ctx.reply(`❌ ${message}`);
  }
});

bot.command('cancel', async (ctx) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat.type !== 'private') return;
  userbotQrLoginCancellers.get(String(ctx.from.id))?.();
});

bot.command('logout', async (ctx) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat.type !== 'private') {
    return ctx.reply('This command is only available to the configured bot owner in a private chat.');
  }
  if (USERBOT_SESSION) {
    return ctx.reply('The session is configured with TELEGRAM_USERBOT_SESSION. Remove that environment variable to disconnect it.');
  }

  userbotLoginWaiters.get(String(ctx.from.id))?.reject(new Error('Sign-in canceled by the owner.'));
  if (userbotClientPromise) {
    try {
      const client = await userbotClientPromise;
      await client.disconnect();
    } catch (error) {
      console.warn('[userbot logout]', error?.message || error);
    }
  }
  userbotClientPromise = undefined;
  await rm(USERBOT_SESSION_FILE, { force: true });
  await ctx.reply('✅ Telegram account disconnected and its saved session removed.');
});

const indexingState = new Map();

bot.command('channels', async (ctx) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat.type !== 'private') {
    return ctx.reply('This command is only available to the configured bot owner in a private chat.');
  }
  try {
    const client = await getUserbotClient();
    const dialogs = await client.getDialogs({ limit: 500 });
    const channels = dialogs
      .filter((dialog) => dialog.isChannel || dialog.isGroup)
      .slice(0, 40)
      .map((dialog) => `• ${dialog.title || 'Untitled'} (${dialog.id})`);
    for (const dialog of dialogs) {
      if (!dialog.isChannel && !dialog.isGroup) continue;
      await registerChannel({
        telegramChatId: String(dialog.id),
        title: dialog.title || 'Untitled',
        channelType: dialog.isChannel ? 'channel' : 'group',
        indexingEnabled: true,
      });

      bot.command('addchannel', async (ctx) => {
        if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat.type !== 'private') {
          return ctx.reply('This command is only available to the configured bot owner in a private chat.');
        }
        const chatId = (ctx.match || '').trim();
        if (!/^[-]?\d{5,30}$/.test(chatId)) {
          return ctx.reply('Usage: /addchannel -1001234567890');
        }
        try {
          const channel = await registerChannel({
            telegramChatId: chatId,
            telegramChannelId: chatId,
            title: `Telegram ${chatId}`,
            channelType: chatId.startsWith('-100') ? 'channel' : 'group',
            enabled: true,
            indexingEnabled: true,
          });
          await ctx.reply(`✅ Channel registered: ${channel?.telegramChannelId || chatId}`);
        } catch (error) {
          await ctx.reply(`❌ Could not register channel: ${error?.message || 'Unknown error'}`);
        }
      });

      bot.command('removechannel', async (ctx) => {
        if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat.type !== 'private') {
          return ctx.reply('This command is only available to the configured bot owner in a private chat.');
        }
        const chatId = (ctx.match || '').trim();
        if (!/^[-]?\d{5,30}$/.test(chatId)) {
          return ctx.reply('Usage: /removechannel -1001234567890');
        }
        const channels = await getAllChannels();
        const channel = channels.find((item) => String(item.telegramChannelId || item.telegramChatId) === chatId);
        if (!channel?.id) return ctx.reply('That channel is not registered.');
        const deleted = await deleteChannel(String(channel.id));
        await ctx.reply(deleted ? '✅ Channel removed from indexing.' : '❌ Channel could not be removed.');
      });
    }
    await ctx.reply(channels.length
      ? `Accessible channels and groups:\n${channels.join('\n')}`
      : 'No accessible channels or groups were found.');
  } catch (error) {
    await ctx.reply(`❌ Could not load channels: ${error?.message || 'Unknown error'}`);
  }
});

bot.command(['scan', 'sync'], async (ctx) => {
  if (process.env.ENABLE_TELEGRAM_INDEXER === 'false') {
    return ctx.reply('Telegram indexing is disabled. Set ENABLE_TELEGRAM_INDEXER=true on the dedicated worker.');
  }
  if (ctx.chat.type !== 'private') {
    return ctx.reply('Use /scan or /sync in a private chat to protect the indexing workflow.');
  }
  const key = String(ctx.from.id);
  if (indexingState.get(key)?.running) {
    return ctx.reply('A Telegram scan is already running. Use /scanstatus.');
  }
  indexingState.set(key, { running: true, stop: false, processed: 0, duplicates: 0, failed: 0, scannedChannels: 0 });
  ctx.reply('🔄 Telegram background scan started. Use /scanstatus for progress.');

  setImmediate(async () => {
    const state = indexingState.get(key);
    try {
      const client = await getUserbotClient();
      const dialogs = await client.getDialogs({ limit: 500 });
      for (const dialog of dialogs) {
        if (!dialog.entity || state?.stop) break;
        if (!dialog.isChannel && !dialog.isGroup) continue;
        state.scannedChannels++;
        let channelRecord;
        try {
          channelRecord = await registerChannel({
            telegramChatId: String(dialog.id),
            title: dialog.title || 'Untitled',
            channelType: dialog.isChannel ? 'channel' : 'group',
            indexingEnabled: true,
          });
        } catch (error) {
          if (!isDuplicateKeyError(error)) throw error;
        }
        const job = channelRecord?.id
          ? await createIndexingJob({
              channelId: String(channelRecord.id),
              status: 'running',
              lastProcessedMessageId: null,
              retryCount: 0,
            })
          : null;
        if (job?.id) state.jobId = String(job.id);
        const messages = await client.getMessages(dialog.entity, { limit: 100 });
        let lastMessageId = 0;
        for (let messageIndex = 0; messageIndex < messages.length; messageIndex++) {
          const message = messages[messageIndex];
          if (state.stop) break;
          const document = message?.media?.document;
          if (document && videoExtensionFor(document)) {
            state.processed++;
            const alreadyIndexed = await findByTelegramMessage(String(dialog.id), Number(message.id));
            if (!alreadyIndexed) {
              try {
                await createTelegramMedia({
                  sourceId: null,
                  telegramChatId: String(dialog.id),
                  telegramMessageId: Number(message.id),
                  fileReference: `telegram:channel:${dialog.id}:${message.id}`,
                  fileUniqueId: document.id ? String(document.id) : null,
                  fileSize: Number(document.size) || null,
                  mimeType: String(document.mimeType || '').toLowerCase() || null,
                  originalFilename: null,
                });
              } catch (error) {
                if (isDuplicateKeyError(error)) state.duplicates++;
                else {
                  state.failed++;
                  console.warn('[scan] media indexing failed:', error?.message || error);
                }
              }
            } else state.duplicates++;
          }
          if (Number(message.id) > lastMessageId) lastMessageId = Number(message.id);
          if ((messageIndex + 1) % 25 === 0) {
            const progress = `Indexing progress: ${state.processed} media, ${state.duplicates} duplicates, ${state.failed} failed`;
            if (state.progressMessageId) {
              await bot.api.editMessageText(ctx.chat.id, state.progressMessageId, progress).catch(() => {});
            } else {
              const sent = await ctx.reply(progress).catch(() => null);
              state.progressMessageId = sent?.message_id;
            }
          }
        }
        if (job?.id) {
          if (state.stop) {
            await cancelIndexingJob(String(job.id));
          } else {
            await completeIndexingJob(String(job.id), lastMessageId || undefined);
          }
        }
        if (channelRecord?.id && lastMessageId) {
          await updateChannelCheckpoint(String(channelRecord.id), lastMessageId);
        }
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
      if (state) state.running = false;
    } catch (error) {
      if (state) {
        state.running = false;
        state.error = error?.message || 'Unknown scan error';
        if (state.jobId) {
          await failIndexingJob(state.jobId, state.error).catch(() => {});
        }
      }
    }
  });
  return;
});

bot.command('scanstatus', async (ctx) => {
  if (ctx.chat.type !== 'private') return;
  const state = indexingState.get(String(ctx.from.id));
  if (!state) return ctx.reply('No Telegram scan has been started in this session.');
  await ctx.reply(
    `Telegram scan: ${state.running ? 'running' : 'stopped'}\n` +
    `Channels scanned: ${state.scannedChannels || 0}\nMedia found: ${state.processed || 0}\n` +
    `Duplicates: ${state.duplicates || 0}\nFailed: ${state.failed || 0}` +
    (state.error ? `\nError: ${state.error}` : ''),
  );
});

bot.command('stopscan', async (ctx) => {
  if (ctx.chat.type !== 'private') return;
  const state = indexingState.get(String(ctx.from.id));
  if (!state?.running) return ctx.reply('No Telegram scan is running.');
  state.stop = true;
  if (state.jobId) {
    await cancelIndexingJob(state.jobId).catch(() => {});
  }
  await ctx.reply('🛑 Stop requested. The scan will stop after the current channel.');
});

bot.command('jobs', async (ctx) => {
  if (String(ctx.from?.id) !== OWNER_ID) return ctx.reply('Only the application owner can view indexing jobs.');
  const jobs = await getIndexingJobs(10).catch(() => []);
  if (!ctx.chat || ctx.chat.type !== 'private') return ctx.reply('Use /jobs in a private chat.');
  if (!jobs.length) return ctx.reply('No indexing jobs found.');
  const lines = jobs.map((job) =>
    `${String(job.id).slice(-8)} · ${job.status || 'unknown'} · processed ${job.totalProcessedMessages || 0} · discovered ${job.discoveredMediaCount || 0} · duplicates ${job.duplicateCount || 0} · failed ${job.failedCount || 0}`);
  await ctx.reply(lines.join('\n'), {
    reply_markup: {
      inline_keyboard: jobs.slice(0, 5).filter((job) => ['failed', 'stopped', 'completed'].includes(job.status)).map((job) => [{
        text: `Retry ${String(job.id).slice(-8)}`,
        callback_data: signed('jr', String(job.id).slice(-12), ctx),
      }]),
    },
  });
});

bot.command('import', async (ctx) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID) {
    return ctx.reply('This command is only available to the configured bot owner.');
  }
  if (ctx.chat.type !== 'private') {
    return ctx.reply('For account safety, use /import in a private chat with this bot.');
  }
  if (!MINI_APP_BASE) {
    return ctx.reply('Set PLAYER_URL before importing videos so Movi4u can create a playable link.');
  }

  const [link, ...titleParts] = (ctx.match || '').split('|');
  if (!link?.trim()) {
    return ctx.reply(
      'Usage: /import https://t.me/c/<channel>/<message> | Movie title\n' +
      'The userbot account must already have access to that private channel.',
    );
  }

  const title = titleParts.join('|').trim();
  const status = await ctx.reply('⏳ Importing the video from Telegram. Large files may take a while.');
  try {
    const imported = await importPrivateChannelVideo(link.trim(), title);
    await ctx.api.editMessageText(
      ctx.chat.id,
      status.message_id,
      `✅ <b>${h(imported.title)}</b> is ready (${(imported.size / 1024 ** 3).toFixed(2)} GB).\n` +
      `This stores only the authorized Telegram reference; no complete video copy is kept by the server.`,
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: '▶️ Watch in Movi4u', url: imported.watchUrl }]],
        },
      },
    );
  } catch (error) {
    console.error('[private-channel import]', error?.message || error);
    await ctx.api.editMessageText(
      ctx.chat.id,
      status.message_id,
      `❌ Import failed: ${error?.message || 'Unknown error'}`,
    );
  }
});

bot.command('addmovie', async (ctx) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID) {
    return ctx.reply('This command is only available to the configured bot owner.');
  }
  if (ctx.chat.type !== 'private') {
    return ctx.reply('For account safety, use /addmovie in a private chat with this bot.');
  }
  if (!MINI_APP_BASE) {
    return ctx.reply('Set PLAYER_URL before adding movies.');
  }
  const [link, ...titleParts] = (ctx.match || '').split('|');
  if (!link?.trim()) {
    return ctx.reply(
      'Usage: /addmovie https://t.me/c/<channel>/<message> | Movie title\n' +
      'The userbot account must already have access to the channel.',
    );
  }
  const status = await ctx.reply('⏳ Resolving the authorized Telegram movie reference...');
  try {
    const imported = await importPrivateChannelVideo(link.trim(), titleParts.join('|').trim());
    await ctx.api.editMessageText(
      ctx.chat.id,
      status.message_id,
      `✅ <b>${h(imported.title)}</b> is ready.\nNo complete movie file was stored by the server.`,
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: '▶️ Watch in Movi4u', url: imported.watchUrl }]],
        },
      },
    );
  } catch (error) {
    await ctx.api.editMessageText(
      ctx.chat.id,
      status.message_id,
      `❌ Add movie failed: ${error?.message || 'Unknown error'}`,
    );
  }
});

// ── /save — bypass a URL and add it to the site library (owner only) ─────────
const BYPASS_API_URL = process.env.BYPASS_API_URL || 'https://api.betafiles.qzz.io';
const BYPASS_API_KEY = process.env.BYPASS_API_KEY || '';
const TMDB_IMG_BASE  = 'https://image.tmdb.org/t/p/w500';

/**
 * Call the bypass API and return resolved links.
 */
async function callBypassApi(url, force = false) {
  if (!BYPASS_API_KEY) throw new Error('BYPASS_API_KEY is not configured.');
  const body = JSON.stringify({ url, force });
  const res = await fetch(`${BYPASS_API_URL}/api/bypass`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': BYPASS_API_KEY },
    body,
    signal: AbortSignal.timeout(35000),
  });
  const raw = await res.json();
  if (!res.ok || raw.success === false) {
    return { success: false, error: raw.error || `HTTP ${res.status}`, errorCode: raw.error_code || 'upstream_error', service: raw.service };
  }
  const data = raw.data || {};
  const links = [];
  const rawLinks = data.links ?? raw.links ?? [];
  if (Array.isArray(rawLinks)) {
    for (const item of rawLinks) {
      if (typeof item === 'string') links.push({ url: item });
      else if (item?.url) links.push({ url: item.url, name: item.name, size: item.size, quality: item.quality });
    }
  } else if (typeof rawLinks === 'string') {
    links.push({ url: rawLinks });
  }
  return {
    success: true,
    service: raw.service || 'unknown',
    title: typeof raw.title === 'string' ? raw.title : undefined,
    fileName: data.file_name || raw.title || undefined,
    fileSize: data.file_size || undefined,
    links,
    executionTime: raw.execution_time || '',
  };
}

/**
 * Extract a clean TMDB search title from a raw filename or page title.
 * Returns { title, isSeries } — isSeries=true when the filename contains season/episode markers.
 */
function extractSaveTitle(raw) {
  if (!raw || raw.length < 2) return null;
  const generics = ['google drive files sharing', 'gdrive', 'file sharing', 'download page', 'index of', 'untitled', 'unknown'];
  if (generics.some(g => raw.toLowerCase().includes(g))) return null;

  // Detect series before stripping — S01, S01E01, Season 1, E(01-08) etc.
  const isSeries = /\b(s\d{1,2}|season\s*\d|e\d{1,2}|episode\s*\d|\d+x\d+)/i.test(raw);

  let title = raw
    .replace(/\.(mkv|mp4|avi|mov|wmv|flv|webm|ts)$/i, '')
    // Strip year in brackets
    .replace(/[\[\(]\d{4}[\]\)].*$/i, '')
    // Strip season/episode notation: S03E01, S03 E(01-08), Season 3 Episode 1, E01-08
    .replace(/\b(s\d{1,2}\s*e[\d\-\(\)]+|s\d{1,2}|season\s*\d+(\s*episode\s*\d+)?|e\d{1,2}[\d\-\(\)]*|\d+x\d+)\b.*/i, '')
    // Strip quality/encoding tags and everything after
    .replace(/\b(1080p|720p|480p|2160p|4k|hdr|bluray|webrip|web[-_]dl|dvdrip|hdcam|jhs|x265|x264|hevc|avc|hindi|english|tamil|telugu|dubbed|sub|complete|pack)\b.*/i, '')
    .replace(/[._]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return title.length >= 2 ? { title, isSeries } : null;
}

function extractSaveYear(raw) {
  if (!raw) return undefined;
  const m = raw.match(/\b(19\d{2}|20\d{2})\b/);
  return m ? Number(m[1]) : undefined;
}

function extractSaveQuality(raw) {
  if (!raw) return null;
  const m = raw.match(/\b(2160p|4k|1080p|720p|480p|360p)\b/i);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Score how well a TMDB result matches the query title (0–1).
 * Higher = better match.
 */
function tmdbMatchScore(hit, query) {
  const q = query.toLowerCase().trim();
  const candidates = [
    hit.title, hit.name, hit.original_title, hit.original_name,
  ].filter(Boolean).map(s => s.toLowerCase().trim());

  // Exact match = 1.0
  if (candidates.some(c => c === q)) return 1.0;

  // Check if query words are all present in the title
  const qWords = q.split(/\s+/).filter(w => w.length > 1);
  for (const c of candidates) {
    const cWords = c.split(/\s+/);
    const overlap = qWords.filter(w => cWords.some(cw => cw.startsWith(w))).length;
    if (overlap === qWords.length) return 0.9;
    if (overlap / qWords.length >= 0.8) return 0.7;
  }

  // Starts-with match
  if (candidates.some(c => c.startsWith(q) || q.startsWith(c))) return 0.6;

  return 0;
}

/**
 * Search TMDB robustly:
 * 1. Try preferredType first, then the other
 * 2. For each type, try up to 3 progressively simpler query variants
 * 3. Score results and pick the best confident match
 * 4. Use year to prefer the right version when multiple results exist
 */
async function tmdbSaveSearch(title, preferredType, year) {
  if (!TMDB_KEY || !title) return null;

  // Build query variants from most specific to least
  // e.g. "Avengers Endgame 2019" → ["Avengers Endgame 2019", "Avengers Endgame", "Avengers"]
  const cleanTitle = title.trim();
  const words = cleanTitle.split(/\s+/);
  const variants = [cleanTitle];
  // Drop year from end if present
  const noYear = cleanTitle.replace(/\s+(19|20)\d{2}$/, '').trim();
  if (noYear !== cleanTitle && noYear.length >= 2) variants.push(noYear);
  // Try first 3 words if title is long (catches "The Dark Knight Rises" → "The Dark Knight")
  if (words.length > 3) variants.push(words.slice(0, 3).join(' '));
  // Try first 2 words as last resort
  if (words.length > 2) variants.push(words.slice(0, 2).join(' '));

  const order = preferredType === 'tv' ? ['tv', 'movie'] : ['movie', 'tv'];

  for (const t of order) {
    for (const q of variants) {
      try {
        const url = new URL(`${TMDB_BASE}/search/${t}`);
        url.searchParams.set('api_key', TMDB_KEY);
        url.searchParams.set('query', q);
        url.searchParams.set('language', 'en-US');
        if (year) url.searchParams.set('year', String(year));
        const res = await fetch(url.toString(), { signal: AbortSignal.timeout(10000) });
        if (!res.ok) continue;
        const data = await res.json();
        const results = data.results ?? [];
        if (!results.length) continue;

        // Score all results and pick the best one above threshold
        const scored = results
          .slice(0, 5)
          .map(hit => ({ hit, score: tmdbMatchScore(hit, noYear || cleanTitle) }))
          .sort((a, b) => b.score - a.score);

        const best = scored[0];
        // Accept if score is good enough, or if it's the only result
        if (best && (best.score >= 0.6 || results.length === 1)) {
          return { hit: best.hit, type: t };
        }
        // If year matches, accept even a weaker title match
        if (year && best) {
          const hitYear = Number(
            (best.hit.release_date ?? best.hit.first_air_date ?? '').slice(0, 4)
          );
          if (hitYear === year && best.score >= 0.4) {
            return { hit: best.hit, type: t };
          }
        }
      } catch (_) { /* try next variant */ }
    }
  }

  return null;
}

/**
 * Save bypass results directly to MongoDB (same process as the API server).
 * Does NOT require API_BASE_URL — calls DB functions directly.
 */
async function ingestToSite(inputUrl, { mediaType = 'movie', quality, language, force = false } = {}) {
  // ── 1. Bypass ──────────────────────────────────────────────────────────────
  const bypass = await callBypassApi(inputUrl, force);
  if (!bypass.success) {
    throw new Error(`Bypass failed (${bypass.service || 'unknown'}): ${bypass.error}`);
  }
  if (!bypass.links.length) {
    throw new Error(`Bypass returned no links for this URL (service: ${bypass.service}).`);
  }

  // ── 2. Auto-detect TMDB ───────────────────────────────────────────────────
  const rawTitle = bypass.fileName ?? bypass.title;
  const extracted = extractSaveTitle(rawTitle);
  let tmdbHit = null;
  let resolvedType = mediaType;

  if (extracted) {
    // If filename contains S01/Season markers, search tv first regardless of hint
    const preferredType = extracted.isSeries ? 'tv' : mediaType;
    const year = extractSaveYear(rawTitle);
    const found = await tmdbSaveSearch(extracted.title, preferredType, year);
    if (found) {
      tmdbHit = found.hit;
      resolvedType = found.type;
    }
  }

  const title =
    tmdbHit?.title ?? tmdbHit?.name ?? tmdbHit?.original_title ?? tmdbHit?.original_name ??
    extracted?.title ?? 'Unknown Title';
  const releaseYear = tmdbHit
    ? Number((tmdbHit.release_date ?? tmdbHit.first_air_date ?? '').slice(0, 4)) || undefined
    : extractSaveYear(rawTitle);
  const posterPath = tmdbHit?.poster_path ? `${TMDB_IMG_BASE}${tmdbHit.poster_path}` : null;

  // ── 3. Upsert mediaItem ───────────────────────────────────────────────────
  let mediaItem = tmdbHit?.id
    ? await getMediaItemByTmdbId(tmdbHit.id, resolvedType)
    : null;

  if (!mediaItem) {
    if (tmdbHit?.id) {
      // Known TMDB title — safe to upsert on the unique (tmdbId, mediaType) index
      try {
        mediaItem = await upsertMediaItem({
          tmdbId: tmdbHit.id,
          mediaType: resolvedType,
          title,
          releaseYear,
          posterPath,
          metadata: {
            overview: tmdbHit?.overview ?? '',
            voteAverage: tmdbHit?.vote_average ?? null,
            genreIds: tmdbHit?.genre_ids ?? [],
            bypassService: bypass.service,
            ingestedAt: new Date().toISOString(),
          },
        });
      } catch (err) {
        if (isDuplicateKeyError(err)) {
          // Race condition — another request upserted it first; just fetch it
          mediaItem = await getMediaItemByTmdbId(tmdbHit.id, resolvedType);
        } else {
          throw err;
        }
      }
    } else {
      // No TMDB match — check by title+type first to avoid creating duplicates,
      // then insert fresh (no tmdbId → never touches the unique index)
      const db = await getMongoDb();
      const existing = await db.collection('mediaItems').findOne({
        title: String(title),
        mediaType: resolvedType,
        tmdbId: { $exists: false },
      });
      if (existing) {
        mediaItem = { ...existing, id: String(existing._id), _id: undefined };
      } else {
        mediaItem = await createMediaItem({
          mediaType: resolvedType,
          title,
          releaseYear,
          posterPath: posterPath ?? null,
          metadata: {
            overview: '',
            bypassService: bypass.service,
            ingestedAt: new Date().toISOString(),
          },
        });
      }
    }
  }

  if (!mediaItem?.id) throw new Error('Failed to save media item to database.');

  const mediaId = String(mediaItem.id);

  // ── 4. Save each link as a mediaSource ────────────────────────────────────
  const saved = [];
  const skipped = [];

  for (const link of bypass.links) {
    // Basic URL validation — must be http(s), no private IPs
    let parsed;
    try { parsed = new URL(link.url); } catch { skipped.push({ url: link.url, reason: 'invalid URL' }); continue; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      skipped.push({ url: link.url, reason: 'not HTTP(S)' }); continue;
    }

    const existing = await findMediaSourceByReference('direct', link.url);
    if (existing) {
      // Backfill originUrl on sources saved before this feature existed
      if (!existing.originUrl && inputUrl) {
        await updateMediaSource(String(existing.id), { originUrl: inputUrl });
      }
      saved.push({ id: existing.id, url: link.url, duplicate: true }); continue;
    }

    const qualityLabel = quality ?? link.quality ?? extractSaveQuality(link.name) ?? null;
    try {
      const source = await createMediaSource({
        mediaId,
        provider: 'direct',
        sourceType: parsed.protocol === 'https:' ? 'direct_https' : 'direct_http',
        sourceReference: link.url,
        originUrl: inputUrl,                          // original bypass page URL for auto-refresh
        label: link.name ?? qualityLabel ?? null,
        quality: qualityLabel,
        language: language ?? null,
        container: null,
        mimeType: null,
        fileSize: null,
        duration: null,
        isActive: true,
        isAvailable: true,
        status: 'available',
        supportsRange: false,
        expiresAt: null,
        audioLanguages: [],
        subtitleLanguages: [],
        format: null,
        resolution: null,
      });
      if (source) saved.push({ id: source.id, url: link.url, quality: qualityLabel, duplicate: false });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        const dup = await findMediaSourceByReference('direct', link.url);
        saved.push({ id: dup?.id, url: link.url, duplicate: true });
      } else {
        skipped.push({ url: link.url, reason: err?.message || 'db error' });
      }
    }
  }

  return {
    media: {
      id: mediaId,
      tmdbId: mediaItem.tmdbId ?? null,
      mediaType: mediaItem.mediaType,
      title: mediaItem.title,
      releaseYear: mediaItem.releaseYear ?? null,
      posterPath,
    },
    bypass: {
      service: bypass.service,
      executionTime: bypass.executionTime,
      resolvedLinks: bypass.links.length,
    },
    sources: { saved, skipped },
  };
}

bot.command('save', async (ctx) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat.type !== 'private') {
    return ctx.reply('This command is only available to the configured bot owner in a private chat.');
  }

  // Usage: /save <url> [movie|tv] [quality] [language]
  // e.g.:  /save https://gdflix.dad/file/abc123 movie 1080p en
  const parts = (ctx.match || '').trim().split(/\s+/);
  const url = parts[0];
  if (!url || !url.startsWith('http')) {
    return ctx.reply(
      '📎 <b>Usage:</b> <code>/save &lt;url&gt; [movie|tv] [quality] [language]</code>\n\n' +
      '<b>Examples:</b>\n' +
      '<code>/save https://gdflix.dad/file/abc123</code>\n' +
      '<code>/save https://hblinks.lol/xyz movie 1080p en</code>\n\n' +
      'The bot will:\n' +
      '1. Extract the direct download/stream link\n' +
      '2. Auto-detect the movie/series from TMDB\n' +
      '3. Add it to the site library',
      { parse_mode: 'HTML' },
    );
  }

  const mediaType = ['movie', 'tv'].includes(parts[1]?.toLowerCase()) ? parts[1].toLowerCase() : 'movie';
  const quality   = parts[2] || null;
  const language  = parts[3] || null;

  const status = await ctx.reply('⏳ Sending to bypass API...');

  try {
    const result = await ingestToSite(url, { mediaType, quality, language });

    const { media, bypass, sources } = result;
    const savedCount  = sources.saved.filter(s => !s.duplicate).length;
    const dupCount    = sources.saved.filter(s => s.duplicate).length;
    const skippedCount = sources.skipped.length;

    let msg = `✅ <b>${h(media.title)}</b>`;
    if (media.releaseYear) msg += ` (${media.releaseYear})`;
    msg += `\n`;
    if (media.tmdbId) msg += `📌 TMDB #${media.tmdbId} · <i>${media.mediaType}</i>\n`;
    msg += `\n`;
    msg += `🔗 <b>Bypass:</b> ${bypass.service} · ${bypass.resolvedLinks} link(s) · ${bypass.executionTime}\n`;
    msg += `💾 <b>Saved:</b> ${savedCount} new source(s)`;
    if (dupCount) msg += ` · ${dupCount} already existed`;
    if (skippedCount) msg += ` · ${skippedCount} skipped`;

    const keyboard = [];
    if (media.tmdbId) {
      const watchUrl = MINI_APP_BASE
        ? `${MINI_APP_BASE}?type=${media.mediaType}&title=${encodeURIComponent(media.title)}${media.tmdbId ? `&tmdb=${media.tmdbId}` : ''}`
        : null;
      // Telegram rejects localhost/private URLs in inline keyboard buttons
      const isPublicUrl = watchUrl && /^https:\/\//i.test(watchUrl);
      if (isPublicUrl) keyboard.push([{ text: '▶️ Watch on Movi4u', url: watchUrl }]);
    }

    await ctx.api.editMessageText(ctx.chat.id, status.message_id, msg, {
      parse_mode: 'HTML',
      reply_markup: keyboard.length ? { inline_keyboard: keyboard } : undefined,
    });
  } catch (err) {
    console.error('[/save]', err?.message || err);
    await ctx.api.editMessageText(
      ctx.chat.id,
      status.message_id,
      `❌ <b>Save failed:</b> ${h(err?.message || 'Unknown error')}`,
      { parse_mode: 'HTML' },
    );
  }
});

async function sendMovi4uLink(ctx, openAsWebApp) {
  if (!MINI_APP_BASE) {
    await ctx.reply('⚠️ Movi4u URL is not configured. Set PLAYER_URL and restart the bot.');
    return;
  }
  const destinationUrl = new URL(MINI_APP_BASE);
  if (openAsWebApp) destinationUrl.searchParams.set('library', '1');
  else destinationUrl.searchParams.delete('library');
  const openButton = openAsWebApp
    ? { text: 'Open My Library', web_app: { url: destinationUrl.toString() } }
    : { text: 'Browse Movi4u', url: destinationUrl.toString() };
  const message = openAsWebApp
    ? '📚 <b>Your Movi4u library</b>\n\nContinue watching, revisit your watchlist, or open titles you liked.'
    : '🎬 <b>Browse Movi4u</b>\n\nExplore movie and series metadata in your browser.';
  await ctx.reply(message, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [[openButton]],
    },
  });
}

bot.command('web', (ctx) => sendMovi4uLink(ctx, false));

async function isGroupAdministrator(ctx) {
  if (String(ctx.from?.id) === OWNER_ID) return true;
  if (!ctx.chat || !['group', 'supergroup'].includes(ctx.chat.type)) return ctx.chat?.type === 'private';
  try {
    const administrators = await ctx.api.getChatAdministrators(ctx.chat.id);
    return administrators.some((member) =>
      String(member.user.id) === String(ctx.from?.id) && ['creator', 'administrator'].includes(member.status));
  } catch {
    return false;
  }
}

bot.command('groupsettings', async (ctx) => {
  if (!ctx.chat || !['group', 'supergroup'].includes(ctx.chat.type)) {
    return ctx.reply('Use /groupsettings in a group.');
  }
  if (!await isGroupAdministrator(ctx)) return ctx.reply('Only group administrators or the application owner can change settings.');
  const settings = await getTelegramGroupSettings(ctx.chat.id).catch(() => null);
  await ctx.reply(
    `Group settings:\nSearch: ${settings?.groupSearchEnabled !== false ? 'enabled' : 'disabled'}\nPage size: ${settings?.pageSize || 10}\nAllowed filters: ${(settings?.allowedFilters || ['quality', 'language', 'type']).join(', ')}`,
  );
});

bot.command('groupsearch', async (ctx) => {
  if (!ctx.chat || !['group', 'supergroup'].includes(ctx.chat.type)) return ctx.reply('Use /groupsearch in a group.');
  if (!await isGroupAdministrator(ctx)) return ctx.reply('Only group administrators or the application owner can change settings.');
  const value = String(ctx.match || '').trim().toLowerCase();
  if (!['on', 'off'].includes(value)) return ctx.reply('Usage: /groupsearch on or /groupsearch off');
  await upsertTelegramGroupSettings(ctx.chat.id, { groupSearchEnabled: value === 'on' }, ctx.from.id);
  await ctx.reply(`Group search ${value === 'on' ? 'enabled' : 'disabled'}.`);
});

bot.command('forcesub', async (ctx) => {
  if (String(ctx.from?.id) !== OWNER_ID) return ctx.reply('Only the application owner can configure force-subscription.');
  const argument = String(ctx.match || '').trim();
  if (!argument) {
    const settings = await getForceSubscriptionSettings().catch(() => null);
    return ctx.reply(`Force-subscription: ${settings?.enabled === true ? 'enabled' : 'disabled'}\nChannels: ${(settings?.channels || []).join(', ') || 'none'}`);
  }
  if (argument === 'off') {
    await upsertForceSubscriptionSettings({ enabled: false }, ctx.from.id);
    return ctx.reply('Force-subscription disabled.');
  }
  if (argument === 'on') {
    await upsertForceSubscriptionSettings({ enabled: true }, ctx.from.id);
    return ctx.reply('Force-subscription enabled.');
  }
  const channels = argument.split(/\s+/).filter((channel) => /^@[A-Za-z0-9_]{5,32}$/.test(channel));
  if (!channels.length) return ctx.reply('Provide @channel usernames, or use /forcesub on/off.');
  await upsertForceSubscriptionSettings({ channels }, ctx.from.id);
  await ctx.reply(`Authorized subscription channels updated: ${channels.join(', ')}`);
});

async function enforceForceSubscription(ctx) {
  if (String(ctx.from?.id) === OWNER_ID) return true;
  const settings = await getForceSubscriptionSettings().catch(() => null);
  if (settings?.enabled !== true || !Array.isArray(settings.channels) || !settings.channels.length) return true;
  const unavailable = [];
  const missing = [];
  for (const channel of settings.channels) {
    try {
      const membership = await ctx.api.getChatMember(channel, ctx.from.id);
      if (!['member', 'administrator', 'creator'].includes(membership.status)) missing.push(channel);
    } catch {
      unavailable.push(channel);
    }
  }
  if (missing.length || unavailable.length) {
    const channels = [...new Set([...missing, ...unavailable])].join(', ');
    await ctx.reply(`Join ${channels} to use this feature. Membership checks may be unavailable if the bot cannot access a channel.`);
    return false;
  }
  return true;
}

bot.command('parts', async (ctx) => {
  if (!await enforceForceSubscription(ctx)) return;
  const query = String(ctx.match || '').trim().toLowerCase();
  const groups = await getMediaPartGroups(100).catch(() => []);
  const matches = groups.filter((group) =>
    !query || String(group.mediaTitleKey || '').toLowerCase().includes(query));
  if (!matches.length) return ctx.reply('No confident multipart groups were found.');
  const keyboard = matches.slice(0, 10).map((group) => [{
    text: `${group.mediaTitleKey} (${group.partNumbers.join(', ')})${group.releaseYear ? ` ${group.releaseYear}` : ''}`.slice(0, 60),
    callback_data: signed('pg', String(group.id || '').slice(-12), ctx),
  }]);
  await ctx.reply('Multipart media:', { reply_markup: { inline_keyboard: keyboard } });
});

bot.command('search', async (ctx) => {
  if (!await enforceForceSubscription(ctx)) return;
  const query = String(ctx.match || '').trim();
  if (!query) return ctx.reply('Use /search <title>, for example: /search Avengers Endgame');
  if (query.length > 120) return ctx.reply('Search text must be 120 characters or fewer.');
  const sessionId = await createSearchSession(ctx, query);
  const session = await getSearchSession(sessionId, ctx);
  if (!session) return ctx.reply('Could not start that search.');
  try {
    const result = await getIndexedMedia({ query, page: 1, limit: 10 });
    const keyboard = buildSignedIndexedKeyboard(result.results, ctx);
    if (!keyboard) {
      const suggestions = await suggestIndexedMedia(query, 5).catch(() => []);
      const suggestionText = suggestions.length
        ? `\nDid you mean: ${suggestions.map((item) => item.title).join(', ')}`
        : '';
      await ctx.reply(`No indexed media found for "${h(query)}".${suggestionText}`, { parse_mode: 'HTML' });
      return;
    }
    const navigation = [];
    if (result.totalPages > 1) navigation.push({ text: `Page 1/${result.totalPages}`, callback_data: signed('s', `${sessionId}:1`, ctx) });
    if (result.totalPages > 1) navigation.push({ text: 'Next ▶', callback_data: signed('s', `${sessionId}:2`, ctx) });
    keyboard.push(navigation);
    await ctx.reply(`🔎 <b>Search: ${h(query)}</b>\nPage 1/${result.totalPages}`, {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: keyboard },
    });
  } catch (error) {
    console.error('search error:', error?.message || error);
    await ctx.reply('Could not search indexed media right now.');
  }
});

bot.command('browse', async (ctx) => {
  if (!await enforceForceSubscription(ctx)) return;
  const summary = await getTelegramBrowseSummary(8).catch(() => null);
  const qualityText = summary?.qualities?.slice(0, 4).map((item) => `${item.value} (${item.count})`).join(', ') || 'No indexed qualities';
  const languageText = summary?.languages?.slice(0, 4).map((item) => `${item.value} (${item.count})`).join(', ') || 'No indexed languages';
  await ctx.reply(
    `📂 <b>Browse indexed media</b>\nPopular qualities: ${h(qualityText)}\nPopular languages: ${h(languageText)}\n\nChoose a category or filter:`,
    {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'All', callback_data: signed('browse', 'all:1', ctx) },
            { text: 'Movies', callback_data: signed('browse', 'movie:1', ctx) },
            { text: 'Series', callback_data: signed('browse', 'tv:1', ctx) },
          ],
          [
            { text: '1080p', callback_data: signed('browse', '1080p:1', ctx) },
            { text: '720p', callback_data: signed('browse', '720p:1', ctx) },
            { text: '2160p', callback_data: signed('browse', '2160p:1', ctx) },
          ],
          [
            { text: 'Hindi', callback_data: signed('browse', 'hindi:1', ctx) },
            { text: 'English', callback_data: signed('browse', 'english:1', ctx) },
            { text: 'Unknown', callback_data: signed('browse', 'unknown:1', ctx) },
          ],
        ],
      },
    },
  );
});

bot.command('filters', async (ctx) => {
  const sessionId = await createSearchSession(ctx, '');
  const filterCallback = (kind, value) => signed('ft', `${sessionId}:${kind}:${value}`, ctx);
  await ctx.reply('Choose filters. Filters can be combined in the browse callback menus:', {
    reply_markup: {
      inline_keyboard: [
        [
          { text: 'Movies', callback_data: filterCallback('type', 'movie') },
          { text: 'TV Series', callback_data: filterCallback('type', 'tv') },
        ],
        [
          { text: '360p', callback_data: filterCallback('quality', '360p') },
          { text: '480p', callback_data: filterCallback('quality', '480p') },
          { text: '720p', callback_data: filterCallback('quality', '720p') },
        ],
        [
          { text: '1080p', callback_data: filterCallback('quality', '1080p') },
          { text: '2160p', callback_data: filterCallback('quality', '2160p') },
          { text: 'Unknown', callback_data: filterCallback('quality', 'unknown') },
        ],
        [
          { text: 'Hindi', callback_data: filterCallback('language', 'hindi') },
          { text: 'English', callback_data: filterCallback('language', 'english') },
          { text: 'Marathi', callback_data: filterCallback('language', 'marathi') },
        ],
        [
          { text: 'Tamil', callback_data: filterCallback('language', 'tamil') },
          { text: 'Telugu', callback_data: filterCallback('language', 'telugu') },
          { text: 'Other', callback_data: filterCallback('language', 'other') },
        ],
        [
          { text: '2024', callback_data: filterCallback('year', '2024') },
          { text: '2023', callback_data: filterCallback('year', '2023') },
          { text: '2022', callback_data: filterCallback('year', '2022') },
        ],
        [
          { text: 'Season 1', callback_data: filterCallback('season', '1') },
          { text: 'Episode 1', callback_data: filterCallback('episode', '1') },
        ],
        [
          { text: 'WEB-DL', callback_data: filterCallback('release', 'webdl') },
          { text: 'BluRay', callback_data: filterCallback('release', 'bluray') },
        ],
        [
          { text: 'Telegram', callback_data: filterCallback('source', 'telegram') },
          { text: 'Direct', callback_data: filterCallback('source', 'direct') },
        ],
        [
          { text: 'Clear all', callback_data: filterCallback('clear', 'all') },
          { text: 'Remove type', callback_data: filterCallback('remove', 'type') },
          { text: 'Remove quality', callback_data: filterCallback('remove', 'quality') },
        ],
      ],
    },
  });
});

// ── Auto-ingest: owner sends a URL in private → bypass + save automatically ──
bot.on('message:text', async (ctx, next) => {
  // Only in owner's private chat
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat?.type !== 'private') {
    return next();
  }
  const text = ctx.message.text?.trim() || '';
  // Check if the message is a URL (possibly with optional quality/type hints after it)
  // e.g. "https://gdflix.dev/file/abc" or "https://hubcloud.foo/xyz movie 1080p"
  const parts = text.split(/\s+/);
  const url = parts[0];
  if (!url || !/^https?:\/\//i.test(url)) {
    // Not a URL — pass through to normal search/request handlers
    return next();
  }

  // Parse optional hints: [movie|tv] [quality] [language]
  const mediaType = ['movie', 'tv'].includes(parts[1]?.toLowerCase()) ? parts[1].toLowerCase() : 'movie';
  const quality   = parts[2] || null;
  const language  = parts[3] || null;

  const status = await ctx.reply('⏳ Bypassing and saving…', { parse_mode: 'HTML' });

  try {
    const result = await ingestToSite(url, { mediaType, quality, language });
    const { media, bypass, sources } = result;
    const savedCount   = sources.saved.filter(s => !s.duplicate).length;
    const dupCount     = sources.saved.filter(s => s.duplicate).length;
    const skippedCount = sources.skipped.length;

    let msg = `✅ <b>${h(media.title)}</b>`;
    if (media.releaseYear) msg += ` (${media.releaseYear})`;
    msg += '\n';
    if (media.tmdbId) msg += `📌 TMDB #${media.tmdbId} · <i>${media.mediaType}</i>\n`;
    msg += `\n🔗 <b>Bypass:</b> ${bypass.service} · ${bypass.resolvedLinks} link(s) · ${bypass.executionTime}\n`;
    msg += `💾 <b>Saved:</b> ${savedCount} new source(s)`;
    if (dupCount) msg += ` · ${dupCount} already existed`;
    if (skippedCount) msg += ` · ${skippedCount} skipped`;

    const keyboard = [];
    if (media.tmdbId && MINI_APP_BASE) {
      const watchUrl = `${MINI_APP_BASE}?type=${media.mediaType}&title=${encodeURIComponent(media.title)}&tmdb=${media.tmdbId}`;
      if (/^https:\/\//i.test(watchUrl)) {
        keyboard.push([{ text: '▶️ Watch on Movi4u', url: watchUrl }]);
      }
    }

    await ctx.api.editMessageText(ctx.chat.id, status.message_id, msg, {
      parse_mode: 'HTML',
      reply_markup: keyboard.length ? { inline_keyboard: keyboard } : undefined,
    });
  } catch (err) {
    console.error('[auto-ingest]', err?.message || err);
    await ctx.api.editMessageText(
      ctx.chat.id, status.message_id,
      `❌ <b>Save failed:</b> ${h(err?.message || 'Unknown error')}`,
      { parse_mode: 'HTML' },
    );
  }
});

// ── Callback query handler ────────────────────────────────────────────────────
bot.on('callback_query:data', async (ctx) => {
  const chatId   = ctx.chat?.id;
  const userId   = ctx.from?.id;
  if (!chatId) return;
  const data     = ctx.callbackQuery.data || '';

  // Acknowledge immediately so Telegram stops showing the loading spinner
  // For group callbacks on movie/series — we answer with a DM deep-link URL instead
  // Acknowledge for non-group / non-movie callbacks
  try { await ctx.answerCallbackQuery(); } catch (_) {}

  if (data.startsWith('ft_')) {
    const payload = validSigned(data, 'ft', ctx);
    if (!payload) {
      await ctx.editMessageText('Invalid or unauthorized callback.');
      return;
    }
    const parts = payload.split(':');
    const [sessionId, kind, value] = parts.length === 3 ? parts : [null, parts[0], parts[1]];
    if (!['type', 'quality', 'language', 'year', 'season', 'episode', 'release', 'source', 'clear', 'remove'].includes(kind)) {
      await ctx.editMessageText('Invalid filter.');
      return;
    }
    if (kind === 'clear') {
      if (sessionId) await updateTelegramSearchSession(sessionId, { filters: {} }).catch(() => null);
      await ctx.editMessageText('All filters cleared.');
      return;
    }
    if (kind === 'remove') {
      if (!['type', 'quality', 'language', 'year', 'season', 'episode', 'release', 'source'].includes(value)) {
        await ctx.editMessageText('Invalid filter to remove.');
        return;
      }
      if (sessionId) {
        const session = await getSearchSession(sessionId, ctx);
        if (!session) {
          await ctx.editMessageText('Filter session expired.');
          return;
        }
        const filters = { ...(session.filters || {}) };
        delete filters[value === 'release' ? 'releaseType' : value === 'source' ? 'sourceType' : value];
        await updateTelegramSearchSession(sessionId, { filters }).catch(() => null);
        searchSessions.set(sessionId, { ...session, filters });
      }
      await ctx.editMessageText(`Removed ${value} filter.`);
      return;
    }
    const allowed = {
      type: ['movie', 'tv'],
      quality: ['360p', '480p', '720p', '1080p', '2160p', 'unknown'],
      language: ['hindi', 'english', 'marathi', 'tamil', 'telugu', 'malayalam', 'kannada', 'bengali', 'other'],
      year: /^\d{4}$/,
      season: /^\d{1,2}$/,
      episode: /^\d{1,3}$/,
      release: ['webdl', 'bluray'],
      source: ['telegram', 'direct'],
    };
    const validValue = allowed[kind] instanceof RegExp ? allowed[kind].test(value) : allowed[kind].includes(value);
    if (!validValue) {
      await ctx.editMessageText('Invalid filter value.');
      return;
    }
    let options = { page: 1, limit: 10 };
    if (sessionId) {
      const session = await getSearchSession(sessionId, ctx);
      if (!session) {
        await ctx.editMessageText('Filter session expired.');
        return;
      }
      options = { page: 1, limit: 10, ...(session.filters || {}) };
    }
    if (kind === 'type') options.type = value;
    if (kind === 'quality') options.quality = value;
    if (kind === 'language') options.language = value;
    if (kind === 'year') options.year = value;
    if (kind === 'season') options.season = value;
    if (kind === 'episode') options.episode = value;
    if (kind === 'release') options.releaseType = value === 'webdl' ? 'web-dl' : value;
    if (kind === 'source') options.sourceType = value;
    if (sessionId) {
      const storedFilters = Object.fromEntries(Object.entries(options).filter(([key]) => !['page', 'limit'].includes(key)));
      await updateTelegramSearchSession(sessionId, { filters: storedFilters }).catch(() => null);
      searchSessions.set(sessionId, { ...(await getSearchSession(sessionId, ctx)), filters: storedFilters });
    }
    try {
      const result = await getIndexedMedia(options);
      const keyboard = buildSignedIndexedKeyboard(result.results, ctx);
      if (!keyboard) {
        await ctx.editMessageText(`No indexed media found for ${kind}: ${value}.`);
        return;
      }
      const active = Object.entries(options)
        .filter(([key]) => !['page', 'limit'].includes(key))
        .map(([key, activeValue]) => `${key}=${activeValue}`)
        .join(', ') || 'none';
      if (sessionId && result.totalPages > 1) {
        keyboard.push([{ text: 'Next ▶', callback_data: signed('s', `${sessionId}:2`, ctx) }]);
      }
      await ctx.editMessageText(`Indexed media · Active filters: ${active} · Page 1/${result.totalPages}`, {
        reply_markup: { inline_keyboard: keyboard },
      });
    } catch {
      await ctx.editMessageText('Could not apply that filter.');
    }
    return;
  }

  if (data.startsWith('pg_')) {
    const payload = validSigned(data, 'pg', ctx);
    if (!payload) {
      await ctx.reply('Invalid or unauthorized callback.');
      return;
    }
    const suffix = payload;
    const groups = await getMediaPartGroups(500).catch(() => []);
    const group = groups.find((item) => String(item.id || '').endsWith(suffix));
    if (!group) {
      await ctx.reply('That multipart group is no longer available.');
      return;
    }
    if (ctx.chat?.type !== 'private') {
      await ctx.reply('Request multipart parts in a private chat for authorized delivery.');
      return;
    }
    const mediaRecords = await Promise.all((group.telegramMediaIds || []).map((id) => getTelegramMedia(String(id)).catch(() => null)));
    let forwarded = 0;
    for (const record of mediaRecords.filter(Boolean)) {
      const reference = String(record.fileReference || '');
      const match = reference.match(/^telegram:channel:(-?\d+):(\d+)$/);
      if (!match) continue;
      try {
        await ctx.api.forwardMessage(ctx.chat.id, match[1], Number(match[2]));
        forwarded++;
      } catch (error) {
        console.warn('[parts] forward failed:', error?.message || error);
      }
    }
    await ctx.reply(forwarded ? `${forwarded} available part(s) sent.` : 'No authorized parts could be delivered.');
    return;
  }

  if (data.startsWith('jr_')) {
    const payload = validSigned(data, 'jr', ctx);
    if (!payload) {
      await ctx.reply('Invalid or unauthorized callback.');
      return;
    }
    if (String(ctx.from?.id) !== OWNER_ID) {
      await ctx.reply('Only the application owner can retry indexing jobs.');
      return;
    }
    const suffix = payload;
    const jobs = await getIndexingJobs(500).catch(() => []);
    const job = jobs.find((item) => String(item.id || '').endsWith(suffix));
    if (!job) {
      await ctx.reply('That indexing job is no longer available.');
      return;
    }
    await retryIndexingJob(String(job.id)).catch(() => null);
    await ctx.reply(`Retry queued for job ${String(job.id).slice(-8)}.`);
    return;
  }

  if (data.startsWith('s_')) {
    const payload = validSigned(data, 's', ctx);
    if (!payload) {
      await ctx.editMessageText('Invalid or unauthorized callback.');
      return;
    }
    const [sessionId, pageText] = payload.split(':');
    const page = /^\d+$/.test(pageText || '') ? Math.max(1, Number(pageText)) : 1;
    const session = await getSearchSession(sessionId, ctx);
    if (!session) {
      await ctx.editMessageText('This search has expired or is no longer available.');
      return;
    }
    try {
      const result = await getIndexedMedia({ query: session.query, page, limit: 10, ...session.filters });
      const keyboard = buildSignedIndexedKeyboard(result.results, ctx);
      if (!keyboard) {
        await ctx.editMessageText('No indexed media found on this page.');
        return;
      }
      const navigation = [];
      if (page > 1) navigation.push({ text: '◀ Previous', callback_data: signed('s', `${sessionId}:${page - 1}`, ctx) });
      if (page < result.totalPages) navigation.push({ text: 'Next ▶', callback_data: signed('s', `${sessionId}:${page + 1}`, ctx) });
      if (navigation.length) keyboard.push(navigation);
      await ctx.editMessageText(`🔎 <b>Search: ${h(session.query)}</b>\nPage ${page}/${result.totalPages}`, {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: keyboard },
      });
    } catch (error) {
      await ctx.editMessageText('Could not load that search page.');
    }
    return;
  }

  if (data.startsWith('browse_')) {
    const payload = validSigned(data, 'browse', ctx);
    if (!payload) {
      await ctx.editMessageText('Invalid or unauthorized callback.');
      return;
    }
    const [filter, pagePart = '1'] = payload.split(':');
    const page = /^\d+$/.test(pagePart) ? Math.max(1, Number(pagePart)) : 1;
    let type = '';
    let query = '';
    let quality = '';
    let language = '';
    if (filter === 'movie' || filter === 'tv') type = filter;
    else if (/^(360p|480p|720p|1080p|2160p|unknown)$/i.test(filter)) quality = filter;
    else if (/^(hindi|english|marathi|tamil|telugu|malayalam|kannada|bengali|unknown|other)$/i.test(filter)) language = filter;
    else if (filter !== 'all') query = filter;
    try {
      const indexed = await getIndexedMedia({ type, query, quality, language, page, limit: 10 });
      const keyboard = buildSignedIndexedKeyboard(indexed.results, ctx);
      if (!keyboard) {
        await ctx.editMessageText('❌ No indexed media found for this filter.');
        return;
      }
      const navigation = [];
      if (page > 1) navigation.push({ text: '◀ Previous', callback_data: signed('browse', `${filter}:${page - 1}`, ctx) });
      if (page < indexed.totalPages) navigation.push({ text: 'Next ▶', callback_data: signed('browse', `${filter}:${page + 1}`, ctx) });
      if (navigation.length) keyboard.push(navigation);
      await ctx.editMessageText(
        `📂 <b>Indexed media</b>\nFilter: <b>${h(filter)}</b> · Page ${page}/${indexed.totalPages}\n\nTap a title for details:`,
        {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: keyboard },
        },
      );
    } catch (error) {
      console.error('browse error:', error?.message || error);
      await ctx.editMessageText('⚠️ Could not load indexed media.');
    }
    return;
  }

  if (data.startsWith('idx_')) {
    const mediaId = validSigned(data, 'idx', ctx);
    if (!mediaId || !/^[a-zA-Z0-9]+$/.test(mediaId)) {
      await ctx.reply('Invalid or unauthorized callback.');
      return;
    }
    await sendIndexedMediaDetail(chatId, mediaId);
    return;
  }

  if (data.startsWith('indexed_')) {
    await sendIndexedMediaDetail(chatId, data.slice('indexed_'.length));
    return;
  }

});

// ── Bot error handler ─────────────────────────────────────────────────────────
bot.catch((err) => {
  const msg = err?.message || String(err);
  if (msg.includes('404') || msg.includes('401')) {
    console.error('[Bot] Invalid token or bot not found. Check TELEGRAM_BOT_TOKEN.');
  } else if (msg.includes('409')) {
    console.error('[Bot] Conflict — another instance is running. Stop it first.');
  } else {
    console.error('[Bot Error]', msg);
  }
});

// Register command menu
bot.api.setMyCommands([
  { command: 'browse',         description: '📂 Browse indexed media' },
  { command: 'web',            description: '🌐 Open Movi4u in a browser' },
  { command: 'login',          description: '🔐 Connect Telegram account (QR: /login qr)' },
  { command: 'logout',         description: '🚪 Disconnect Telegram account' },
  { command: 'import',         description: '📤 Import private-channel video (owner)' },
  { command: 'save',           description: '📥 Index a direct URL (owner)' },
  { command: 'channels',       description: '📡 List indexed channels (owner)' },
  { command: 'scan',           description: '🔄 Start indexing scan (owner)' },
  { command: 'scanstatus',     description: '📊 Show scan status (owner)' },
  { command: 'stopscan',       description: '🛑 Stop indexing scan (owner)' },
  { command: 'help',           description: '❓ How to use Movi4u' },
]).catch((err) => console.error('[setMyCommands]', err?.message));

// ── Start with concurrent runner ──────────────────────────────────────────────
// @grammyjs/runner processes multiple updates concurrently (unlike the default
// sequential long-polling), so many users are served simultaneously without blocking.
run(bot);

console.log('🎬 Movi4u is running with concurrent update processing!');
