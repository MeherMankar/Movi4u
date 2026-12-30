import { Bot, InputFile } from 'grammy';
import { run } from '@grammyjs/runner';
import { sanitizeTelegramErrorMessage } from './sanitizeTelegramError.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { parsePrivateMessageLink, videoExtensionFor } from './importSupport.mjs';
import { parseChannelInput } from './channelInput.mjs';
import { createMiniAppWatchUrl } from './watchUrl.mjs';
import {
  extractDdlProviderUrls,
  ingestCatalogLink,
  ingestMessageLinks,
  discoverAdditionalQualities,
  refreshMediaSources,
  refreshProviderLinks,
  resolveBotIngestApiBaseUrl,
} from './channelLinks.mjs';
import { indexBotApiChannelPost } from './botApiChannelIndexer.mjs';
import {
  createAutoScanJob,
  createFullScanJob,
  getActiveChannelJob,
  getApprovedChannel,
  getAutoScanCandidates,
} from './indexingScheduler.mjs';
import { copyPrivateTelegramUpload } from './privateUpload.mjs';
import { forwardIndexedTelegramFile, parseTelegramFileReference } from './telegramDelivery.mjs';
import {
  connectUserbotClient,
  loadUserbotSession,
  persistUserbotSession,
} from './userbotSession.mjs';
import { waitForTelegramSessionStartup } from '@workspace/db/telegramSessionStartup';
import { parseFileName } from './fileParser.mjs';
import { extractSaveTitle, extractSaveYear, mergeDuduxTitleMetadata, saveTitleFromUrl } from './saveTitle.mjs';
import {
  extractVideoContainer,
  extractVideoQuality,
  isCamOrTheaterPrint,
  parseReportedFileSize,
} from './sourceMetadata.mjs';
import { findTmdbApproval } from './tmdbApproval.mjs';
import { persistRenewedSourceLink } from './sourceRefresh.mjs';
import {
  addSiteWatcher,
  listSiteWatchers,
  normalizeSiteWatchUrl,
  removeSiteWatcher,
  setSiteWatcherActive,
  startSiteWatcherLoop,
} from './siteWatcher.mjs';
import { makeSignedCallback, parseSignedCallback, verifyCallbackPayload } from './callbackSecurity.mjs';
import {
  registerChannel,
  upsertMediaItem,
  countUnverifiedMediaItems,
  getUnverifiedMediaItems,
  deleteUnverifiedMediaItems,
  createMediaSource,
  updateMediaSource,
  createTelegramMedia,
  findByTelegramMessage,
  findMediaSourceByReference,
  findDuplicateMediaSource,
  getMediaItemByTmdbId,
  getMediaItemById,
  deleteMediaItem,
  deleteAllMediaItems,
  getOwnerMediaCatalogue,
  getMediaSourceById,
  getMediaSourcesByMediaId,
  searchIndexedMedia,
  getIndexedMedia,
  suggestIndexedMedia,
  createIndexingJob,
  cancelIndexingJob,
  isDuplicateKeyError,
  findExpiredSources,
  countCamOrTheaterPrintSources,
  getCamOrTheaterPrintSources,
  deleteCamOrTheaterPrintSources,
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
  createTelegramSearchSession,
  getTelegramSearchSession,
  deleteTelegramSearchSession,
  updateTelegramSearchSession,
  consumeTelegramCallbackNonce,
  getIndexingJobs,
  retryIndexingJob,
  getEncryptedUserbotSession,
  saveEncryptedUserbotSession,
  deleteEncryptedUserbotSession,
  renewTelegramUserbotSessionLease,
  releaseTelegramUserbotSessionLease,
  waitForTelegramUserbotSessionLease,
  disconnectMongo,
} from '@workspace/db/mongo';

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TMDB_KEY = process.env.TMDB_API_KEY;
const OWNER_ID = process.env.OWNER_ID ? String(process.env.OWNER_ID) : '';
const BUY_ME_A_COFFEE_URL = 'https://buymeacoffee.com/meherpatilz';
const TMDB_BASE = 'https://api.themoviedb.org/3';
const IMG_BASE = 'https://image.tmdb.org/t/p/w500';
const PLAYER_URL = process.env.PLAYER_URL ||
  process.env.PUBLIC_APP_URL ||
  process.env.RENDER_EXTERNAL_URL ||
  (() => {
    const d = process.env.REPLIT_DEV_DOMAIN || process.env.REPLIT_DOMAINS?.split(',')[0] || '';
    return d ? `https://${d}/movi4u-app/` : '';
  })();
const MINI_APP_BASE = PLAYER_URL;
const PUBLIC_BASE_URL = (() => {
  const raw = process.env.PUBLIC_APP_URL || process.env.RENDER_EXTERNAL_URL || PLAYER_URL;
  try {
    return raw ? new URL(raw).origin : '';
  } catch {
    return '';
  }
})();
const API_BASE_URL = process.env.API_BASE_URL?.replace(/\/+$/, '') ||
  `${PUBLIC_BASE_URL || `http://127.0.0.1:${process.env.PORT || 8080}`}/api`;
const BOT_INGEST_API_BASE_URL = resolveBotIngestApiBaseUrl();
const BOT_INGEST_KEY = process.env.BOT_INGEST_KEY || '';
const USERBOT_API_ID = Number(process.env.TELEGRAM_API_ID);
const USERBOT_API_HASH = process.env.TELEGRAM_API_HASH || '';
const USERBOT_SESSION = process.env.TELEGRAM_USERBOT_SESSION || '';
const MAX_IMPORTED_VIDEO_BYTES = Number(process.env.MAX_IMPORTED_VIDEO_BYTES || 4 * 1024 ** 3);
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const MOVIE_STORAGE_DIR = process.env.MOVIE_STORAGE_DIR
  ? path.resolve(PROJECT_ROOT, process.env.MOVIE_STORAGE_DIR)
  : path.join(PROJECT_ROOT, 'data', 'movies');
const USERBOT_SESSION_FILE = path.join(MOVIE_STORAGE_DIR, 'telegram-userbot.session');
const userbotSessionPersistence = {
  load: getEncryptedUserbotSession,
  save: saveEncryptedUserbotSession,
  waitForStartup: waitForTelegramSessionStartup,
};
let userbotClientPromise;
const telegramUserbotLeaseOwner = `bot-${randomUUID()}`;
let telegramUserbotLeaseRenewInterval;
const userbotLoginWaiters = new Map();
const userbotQrLoginCancellers = new Map();
const activeUserbotLogins = new Set();
const pendingChannelApprovals = new Map();
const pendingUnknownMediaCleanup = new Map();
const pendingCamMediaCleanup = new Map();

async function acquireTelegramUserbotLease() {
  await waitForTelegramUserbotSessionLease(telegramUserbotLeaseOwner, 45_000, 500);
  telegramUserbotLeaseRenewInterval = setInterval(() => {
    void renewTelegramUserbotSessionLease(telegramUserbotLeaseOwner, 30_000).catch(() => {});
  }, 20_000);
  telegramUserbotLeaseRenewInterval.unref?.();
}

async function releaseTelegramUserbotLease() {
  if (telegramUserbotLeaseRenewInterval) {
    clearInterval(telegramUserbotLeaseRenewInterval);
    telegramUserbotLeaseRenewInterval = undefined;
  }
  await releaseTelegramUserbotSessionLease(telegramUserbotLeaseOwner).catch(() => {});
}
const pendingMediaDeletion = new Map();
const UNKNOWN_MEDIA_CLEANUP_LIMIT = 500;
const CAM_MEDIA_CLEANUP_LIMIT = 100;

if (!TOKEN) throw new Error('TELEGRAM_BOT_TOKEN is not set');
if (process.env.NODE_ENV === 'production' && !process.env.CALLBACK_SIGNING_SECRET) {
  throw new Error('CALLBACK_SIGNING_SECRET is required in production.');
}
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

function stateSigned(prefix, payload, ctx, ttlMs = 10 * 60 * 1000) {
  const nonce = randomUUID().replace(/-/g, '').slice(0, 8);
  const expiresAt = Date.now() + ttlMs;
  return { callback: signed(prefix, `${payload}:${expiresAt}:${nonce}`, ctx), nonce };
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
  bottomRow.push({ text: '☕ Support', url: BUY_ME_A_COFFEE_URL });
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
}

async function sendIndexedMediaDetail(ctx, mediaId) {
  const chatId = ctx.chat?.id || ctx.from?.id;
  if (!chatId) return;
  const waitMsg = await safeSend(chatId, '⏳ Loading indexed title...');
  try {
    const item = await getMediaItemById(String(mediaId));
    if (!item) {
      await safeEdit(chatId, waitMsg?.message_id, '❌ Indexed title not found.');
      return;
    }
    const sources = await getMediaSourcesByMediaId(String(item.id));
    const approvedChannelIds = new Set((await getAllChannels())
      .filter((channel) => channel.enabled === true && channel.indexingEnabled !== false)
      .map((channel) => String(channel.telegramChannelId || channel.telegramChatId)));
    const telegramSources = sources
      .filter((source) =>
        source.provider === 'telegram' &&
        source.id &&
        source.isActive !== false &&
        source.isAvailable !== false &&
        approvedChannelIds.has(parseTelegramFileReference(source.sourceReference)?.chatId || ''),
      )
      .slice(0, 5);
    const title = String(item.title || 'Untitled');
    const year = item.releaseYear ? String(item.releaseYear) : '';
    const category = item.mediaType === 'tv' ? 'Series' : 'Movie';
    const overview = typeof item.metadata?.overview === 'string' ? item.metadata.overview : '';
    const text =
      `<b>${h(title)}</b>\n` +
      `${category}${year ? ` · ${h(year)}` : ''}\n` +
      `${sources.length} available source${sources.length === 1 ? '' : 's'}\n\n` +
      (overview ? `${h(overview).slice(0, 500)}\n\n` : '') +
      `Open Movi4u to play this title.` +
      (telegramSources.length && ctx.chat?.type !== 'private'
        ? '\n\nOpen this result in a private bot chat to receive Telegram files.'
        : '');
    const watchUrl = new URL(MINI_APP_BASE);
    watchUrl.searchParams.set('type', item.mediaType === 'tv' ? 'tv' : 'movie');
    watchUrl.searchParams.set('title', title);
    watchUrl.searchParams.set('mediaId', String(item.id));
    if (item.tmdbId) watchUrl.searchParams.set('id', String(item.tmdbId));
    if (item.releaseYear) watchUrl.searchParams.set('year', String(item.releaseYear));
    if (overview) watchUrl.searchParams.set('overview', overview.slice(0, 150));
    const keyboard = [];
    if (ctx.chat?.type === 'private') {
      for (const source of telegramSources) {
        const label = String(source.quality || source.container || 'file').slice(0, 16);
        const row = [{
          text: `📥 Send ${label} in Telegram`,
          callback_data: signed('dl', String(source.id), ctx),
        }];
        if (process.env.ENABLE_TELEGRAM_STREAMING === 'true') {
          row.push({
            text: `🔗 Stream ${label}`,
            callback_data: signed('st', String(source.id), ctx),
          });
        }
        keyboard.push(row);
      }
    }
    keyboard.push([{ text: '▶️ Open in Movi4u', url: watchUrl.toString() }]);
    try { await bot.api.deleteMessage(chatId, waitMsg?.message_id); } catch (_) {}
    await safeSend(chatId, text, {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: keyboard },
    });
  } catch (error) {
    console.error('sendIndexedMediaDetail error:', error?.message || error);
    await safeEdit(chatId, waitMsg?.message_id, '⚠️ Could not load indexed title.');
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
// ── Bot init ─────────────────────────────────────────────────────────────────
const bot = new Bot(TOKEN, process.env.TELEGRAM_BOT_API_BASE_URL
  ? { client: { apiRoot: process.env.TELEGRAM_BOT_API_BASE_URL } }
  : {});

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
      await acquireTelegramUserbotLease();
      const session = await loadUserbotSession(USERBOT_SESSION, USERBOT_SESSION_FILE, userbotSessionPersistence);
      if (!session) throw new Error('Sign in to your Telegram account first with /login.');
      return connectUserbotClient(() => new TelegramClient(
        new StringSession(session),
        USERBOT_API_ID,
        USERBOT_API_HASH,
        { connectionRetries: 5 },
      ));
    })().catch(async (error) => {
      await releaseTelegramUserbotLease();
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
    if (await loadUserbotSession(USERBOT_SESSION, USERBOT_SESSION_FILE, userbotSessionPersistence)) throw new Error('A userbot session is already saved. Use /logout first.');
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
    await acquireTelegramUserbotLease();
    await persistUserbotSession(session, userbotSessionPersistence);
    const temporaryFile = `${USERBOT_SESSION_FILE}.${randomUUID()}.tmp`;
    try {
      await mkdir(MOVIE_STORAGE_DIR, { recursive: true });
      await writeFile(temporaryFile, session, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await rename(temporaryFile, USERBOT_SESSION_FILE);
    } catch (error) {
      await rm(temporaryFile, { force: true }).catch((cleanupError) => {
        console.warn('[userbot login] Temporary session-file cleanup failed.', cleanupError?.message || cleanupError);
      });
      console.warn('[userbot login] Session is safely stored in MongoDB, but the local backup could not be written.', error?.message || error);
    }

    userbotClientPromise = Promise.resolve(client);
  } catch (error) {
    if (client) {
      userbotClientPromise = undefined;
      await client.disconnect().catch((disconnectError) => {
        console.warn('[userbot login disconnect]', disconnectError?.message || disconnectError);
      });
      await releaseTelegramUserbotLease();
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
  const parsedName = parseFileName(originalName, {
    channelNames: [channel.title, entity.title, entity.username],
  });
  if (isCamOrTheaterPrint(originalName, message.message, titleOverride)) {
    throw new Error('Cam and theatrical-print releases are not imported.');
  }
  const defaultTitle = parsedName.title || path.parse(originalName).name.replace(/[._]+/g, ' ').trim() || 'Imported movie';
  const searchTitle = String(titleOverride || defaultTitle).trim().slice(0, 120);
  if (!searchTitle) throw new Error('Enter a title for this movie.');
  const tmdbMatch = await tmdbSaveSearch(
    searchTitle,
    parsedName.season != null || parsedName.episode != null ? 'tv' : 'movie',
    parsedName.releaseYear ?? extractSaveYear(searchTitle),
  );
  if (!tmdbMatch?.hit?.id) {
    throw new Error('TMDB could not confidently match this title. Nothing was added to the catalog.');
  }
  const { hit: tmdbHit, type: mediaType } = tmdbMatch;
  const title = tmdbHit.title ?? tmdbHit.name ?? tmdbHit.original_title ?? tmdbHit.original_name;
  if (!title) throw new Error('TMDB returned no usable title. Nothing was added to the catalog.');
  const releaseYear =
    Number((tmdbHit.release_date ?? tmdbHit.first_air_date ?? '').slice(0, 4)) ||
    parsedName.releaseYear;
  const posterPath = tmdbHit.poster_path ? `${TMDB_IMG_BASE}${tmdbHit.poster_path}` : null;
  const source = `telegram:channel:-100${channelId}:${messageId}`;
  const telegramChatId = `-100${channelId}`;
  let mediaItem;
  try {
    mediaItem = await upsertMediaItem({
      tmdbId: tmdbHit.id,
      mediaType,
      title,
      releaseYear,
      posterPath,
      metadata: {
        overview: tmdbHit.overview ?? '',
        voteAverage: tmdbHit.vote_average ?? null,
        genreIds: tmdbHit.genre_ids ?? [],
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
    mediaItem = await getMediaItemByTmdbId(tmdbHit.id, mediaType);
  }
  if (!mediaItem?.id) throw new Error('Could not save the TMDB-approved media item.');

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
  watchUrl.searchParams.set('type', mediaType);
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
    await sendIndexedMediaDetail(ctx, param.slice('indexed_'.length));
    return;
  }

  await ctx.reply(
    `🎬 <b>Hey ${name}, welcome to Movi4u!</b>\n\n` +
    `This bot is for authorized movie/series indexing and opening the Movi4u website.\n\n` +
    `Use /search &lt;title&gt; to find indexed files, /help for commands, or /web to open the website. The owner can also send videos privately when upload storage is configured.`,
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
    `/search &lt;title&gt; — Search indexed titles; open in a private chat to receive files from approved channels\n` +
    `The owner can send supported videos privately when UPLOAD_CHANNEL_ID is configured\n` +
    `/web — Open Movi4u in a browser\n\n` +
    `/scan — Re-index approved channels\n` +
    `/sync — Queue new messages from approved channels\n` +
    `/scanstatus — Show scan progress\n` +
    `/stopscan — Cancel queued scans\n\n` +
    `${OWNER_ID ? '/account — Show the connected Telegram account (owner only)\n/login [qr|sms] — Connect your Telegram account (owner only)\n/logout — Disconnect the userbot account\n/save &lt;url&gt; [movie|tv] [quality] [lang] — Bypass a link &amp; add it to the library; forwarded posts with embedded links are also supported\n/addmovie &lt;private post link&gt; | &lt;title&gt; — Add an authorized video reference\n/import &lt;approved channel link&gt; — Queue its history, including supported videos and external links\n/import &lt;private post link&gt; | &lt;title&gt; — Import one private-channel video\n/channels — List accessible chats and approval status (owner)\n/addchannel — Start approval; then forward a post or send a channel link, username, or ID\n/removechannel -1001234567890 — Remove a channel from automatic scanning (owner)\n\n' : ''}` +
    `${OWNER_ID ? '/removeunknown — Preview and confirm removal of catalog items without a valid TMDB ID (owner)\n\n' : ''}` +
    `${OWNER_ID ? '/removecam — Preview and confirm removal of CAM/theatrical-print sources (owner)\n\n' : ''}` +
    `${OWNER_ID ? '/dl &lt;provider&gt; — Refresh all catalog links for a provider to direct links while retaining the original URLs (owner)\n\n' : ''}` +
    `${OWNER_ID ? '/refreshsources &lt;tmdbId&gt; — Re-fetch fresh DDL links for an existing catalog movie or series; reply to a catalog post to target it (owner)\n\n' : ''}` +
    `${OWNER_ID ? '/watch &lt;site_url&gt; [minutes] — Auto-add new posts from a site to Movi4u (owner)\n/watch list|pause|resume|remove — Manage site watchers\n\n' : ''}` +
    `${OWNER_ID ? '/delete &lt;title|id|all&gt; — Preview and confirm deletion of a catalog item or the whole media catalog (owner)\n\n' : ''}` +
    `<i>Telegram file delivery is limited to active approved channels and private chats.</i>`,
    { parse_mode: 'HTML' }
  );
});

bot.command('watch', async (ctx) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat?.type !== 'private') {
    return ctx.reply('This command is only available to the configured bot owner in a private chat.');
  }

  const args = String(ctx.match || '').trim().split(/\s+/).filter(Boolean);
  let [normalizedAction = 'help', rawUrl, intervalText] = args;
  normalizedAction = normalizedAction.toLowerCase();
  if (normalizedAction !== 'add' &&
      !['help', 'list', 'remove', 'pause', 'resume'].includes(normalizedAction)) {
    intervalText = rawUrl;
    rawUrl = normalizedAction;
    normalizedAction = 'add';
  }

  if (normalizedAction === 'add') {
    if (!rawUrl) {
      return ctx.reply('Usage: /watch <site_url> [interval_minutes]');
    }
    try {
      const interval = intervalText === undefined ? 10 : Number(intervalText);
      const result = await addSiteWatcher(rawUrl, interval);
      return ctx.reply(
        `${result.created ? '✅ Added' : '🔄 Updated'} site watcher for ${result.siteUrl}. ` +
        `New posts will be added to Movi4u every ${interval} minute(s); the current page is used as the initial baseline.`,
      );
    } catch (error) {
      return ctx.reply(`Could not add watcher: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  if (normalizedAction === 'list') {
    try {
      const watchers = await listSiteWatchers();
      if (!watchers.length) return ctx.reply('No site watchers configured.');
      const lines = watchers.map((watcher) => {
        const status = watcher.active ? 'active' : 'paused';
        const checkedAt = watcher.lastCheckedAt instanceof Date
          ? watcher.lastCheckedAt.toISOString()
          : 'not checked yet';
        const error = watcher.lastError ? ` · last error: ${watcher.lastError}` : '';
        return `${status} · ${watcher.siteUrl} · every ${watcher.intervalMinutes}m · checked ${checkedAt}${error}`;
      });
      return ctx.reply(lines.join('\n'));
    } catch {
      return ctx.reply('Could not read site watchers. Check MongoDB connectivity.');
    }
  }

  if (['remove', 'pause', 'resume'].includes(normalizedAction)) {
    if (!rawUrl) return ctx.reply(`Usage: /watch ${normalizedAction} <site_url>`);
    try {
      const siteUrl = normalizeSiteWatchUrl(rawUrl);
      const changed = normalizedAction === 'remove'
        ? await removeSiteWatcher(siteUrl)
        : await setSiteWatcherActive(siteUrl, normalizedAction === 'resume');
      return ctx.reply(
        changed
          ? `${normalizedAction === 'remove' ? 'Removed' : normalizedAction === 'pause' ? 'Paused' : 'Resumed'} ${siteUrl}.`
          : `No watcher found for ${siteUrl}.`,
      );
    } catch (error) {
      return ctx.reply(`Could not update watcher: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  return ctx.reply(
    'Site watcher commands:\n' +
    '/watch <site_url> [minutes] (also: /watch add <site_url> [minutes])\n' +
    '/watch list\n' +
    '/watch pause <site_url>\n' +
    '/watch resume <site_url>\n' +
    '/watch remove <site_url>\n\n' +
    'Add a site and interval directly; new posts are imported into Movi4u, not Telegram.',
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

bot.command('account', async (ctx) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat.type !== 'private') {
    return ctx.reply('This command is only available to the configured bot owner in a private chat.');
  }

  try {
    const savedSession = await loadUserbotSession(USERBOT_SESSION, USERBOT_SESSION_FILE, userbotSessionPersistence);
    if (!savedSession) {
      return ctx.reply('No Telegram userbot account is connected. Use /login to connect one.');
    }

    const client = await getUserbotClient();
    const account = await client.getMe();
    const name = [account.firstName, account.lastName].filter(Boolean).join(' ') || 'Name unavailable';
    const digits = String(account.phone || '').replace(/\D/g, '');
    const phone = digits
      ? `${String(account.phone).trim().startsWith('+') ? '+' : ''}${digits.length > 4 ? `${'*'.repeat(digits.length - 4)}${digits.slice(-4)}` : '*'.repeat(digits.length)}`
      : 'Not provided by Telegram';
    const username = account.username ? `@${account.username}` : 'No username';
    const sessionSource = USERBOT_SESSION ? 'Environment configuration' : 'Saved by /login';

    await ctx.reply(
      `Connected Telegram userbot account\n` +
      `Name: ${name}\nUsername: ${username}\nPhone: ${phone}\nTelegram ID: ${account.id}\n` +
      `Session: ${sessionSource}\n\n` +
      (USERBOT_SESSION
        ? 'To disconnect this account, remove TELEGRAM_USERBOT_SESSION from the service environment and restart the service.'
        : 'To disconnect it, use /logout. To connect a different account, use /logout and then /login. Only one userbot account can be connected at a time.'),
    );
  } catch (error) {
    console.error('[userbot account]', error?.message || error);
    await ctx.reply(`Could not check the connected Telegram account: ${error?.message || 'Unknown error'}`);
  }
});

bot.command('cancel', async (ctx) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat.type !== 'private') return;
  const canceledChannelApproval = pendingChannelApprovals.delete(String(ctx.from.id));
  const canceledUnknownMediaCleanup = pendingUnknownMediaCleanup.delete(String(ctx.from.id));
  const canceledCamMediaCleanup = pendingCamMediaCleanup.delete(String(ctx.from.id));
  const canceledMediaDeletion = pendingMediaDeletion.delete(String(ctx.from.id));
  userbotQrLoginCancellers.get(String(ctx.from.id))?.();
  if (canceledChannelApproval || canceledUnknownMediaCleanup || canceledCamMediaCleanup || canceledMediaDeletion) await ctx.reply('Pending operation canceled.');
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
  await releaseTelegramUserbotLease();
  await deleteEncryptedUserbotSession();
  await rm(USERBOT_SESSION_FILE, { force: true });
  await ctx.reply('✅ Telegram account disconnected and its saved session removed.');
});

bot.command('channels', async (ctx) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat.type !== 'private') {
    return ctx.reply('This command is only available to the configured bot owner in a private chat.');
  }
  try {
    const registered = await getAllChannels();
    const channels = registered
      .filter((channel) => channel.enabled === true && channel.indexingEnabled !== false)
      .slice(0, 40)
      .map((channel) =>
        `Approved · ${channel.title || 'Untitled'} (${channel.telegramChannelId || channel.telegramChatId})`,
      );
    await ctx.reply(channels.length
      ? `Approved channels (new posts are indexed when the bot is an administrator):\n${channels.join('\n')}\n\nUse /addchannel with a channel ID, username, or link to approve another.`
      : 'No channels are approved. Add the bot as an administrator in a channel, then use /addchannel with its ID, username, or link.');
  } catch (error) {
    await ctx.reply(`❌ Could not load channels: ${error?.message || 'Unknown error'}`);
  }
});

async function approveChannel(ctx, input) {
  const entity = await ctx.api.getChat(input);
  if (!['channel', 'supergroup', 'group'].includes(entity.type)) {
    throw new Error('That Telegram chat is not a channel or group.');
  }
  const chatId = String(entity.id);
  const botAccount = await ctx.api.getMe();
  const botMember = await ctx.api.getChatMember(entity.id, botAccount.id);
  if (!['administrator', 'creator'].includes(botMember.status)) {
    throw new Error('Add the bot as an administrator before approving this chat.');
  }
  const title = entity.title || `Telegram ${chatId}`;
  const channel = await registerChannel({
    telegramChatId: chatId,
    telegramChannelId: chatId,
    username: entity.username || null,
    title,
    channelType: entity.type === 'channel' ? 'channel' : 'group',
    enabled: true,
    indexingEnabled: true,
  });
  return { chatId, title: channel?.title || title };
}

bot.command('addchannel', async (ctx) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat.type !== 'private') {
    return ctx.reply('This command is only available to the configured bot owner in a private chat.');
  }
  const input = parseChannelInput({ text: ctx.match || '' });
  if (!input) {
    pendingChannelApprovals.set(String(ctx.from.id), {
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
    return ctx.reply(
      'Add the bot as a channel administrator, then send its t.me link, @username, or numeric ID (for example -1001234567890). Use /cancel to stop.',
    );
  }
  pendingChannelApprovals.delete(String(ctx.from.id));
  try {
    const channel = await approveChannel(ctx, input);
    await ctx.reply(`✅ Approved ${channel.title} (${channel.chatId}). New posts will be indexed while the bot is an administrator.`);
  } catch (error) {
    await ctx.reply(`❌ Could not approve channel: ${error?.message || 'Unknown error'}`);
  }
});

bot.on('message', async (ctx, next) => {
  const userId = String(ctx.from?.id || '');
  if (
    !OWNER_ID ||
    userId !== OWNER_ID ||
    ctx.chat?.type !== 'private' ||
    !pendingChannelApprovals.has(userId)
  ) {
    return next();
  }

  const pending = pendingChannelApprovals.get(userId);
  if (pending.expiresAt <= Date.now()) {
    pendingChannelApprovals.delete(userId);
    return next();
  }

  if (ctx.message.text?.startsWith('/')) return next();

  const input = parseChannelInput(ctx.message);
  if (!input) {
    return ctx.reply(
      'I could not identify that chat. Send its t.me link, @username, or numeric ID. Use /cancel to stop.',
    );
  }

  try {
    const channel = await approveChannel(ctx, input);
    pendingChannelApprovals.delete(userId);
    await ctx.reply(`✅ Approved ${channel.title} (${channel.chatId}). New posts will be indexed while the bot is an administrator.`);
  } catch (error) {
    await ctx.reply(
      `❌ Could not approve that channel: ${error?.message || 'Unknown error'}\nConfirm the bot is an administrator, then try the link, username, or ID again, or use /cancel.`,
    );
  }
});

bot.on('message', async (ctx, next) => {
  const message = ctx.message;
  if (!message?.video && !message?.document) return next();
  if (
    !OWNER_ID ||
    String(ctx.from?.id) !== OWNER_ID ||
    ctx.chat?.type !== 'private'
  ) {
    return next();
  }

  const status = await ctx.reply('Checking your private video upload...');
  try {
    const result = await copyPrivateTelegramUpload({
      message,
      userId: ctx.from.id,
      ownerId: OWNER_ID,
      chatType: ctx.chat.type,
      storageChatId: (
        process.env.UPLOAD_CHANNEL_ID ||
        process.env.TELEGRAM_PRIVATE_UPLOAD_CHANNEL_ID ||
        ''
      ).trim(),
      api: ctx.api,
    });
    const messages = {
      no_video: 'Send a video file to add it to the library.',
      unsupported: 'This file type is not supported. Send a recognized video file.',
      storage_not_configured: 'Private uploads are not configured. Set UPLOAD_CHANNEL_ID first.',
      storage_channel_not_approved: 'The configured private upload channel must be active in /channels. Approve it with /addchannel.',
      storage_channel_must_be_private: 'The upload destination must be a private Telegram channel with no public username.',
      invalid_message: 'Telegram did not provide a valid upload message.',
      blocked_release: 'This release is not accepted for indexing.',
      duplicate: 'This file is already indexed.',
    };

    if (result.status === 'indexed' && result.sourceReference) {
      const source = await findMediaSourceByReference('telegram', result.sourceReference);
      if (source?.mediaId) {
        await safeEdit(ctx.chat.id, status.message_id, `Added <b>${h(result.title)}</b> from your private upload.`);
        await sendIndexedMediaDetail(ctx, String(source.mediaId));
        return;
      }
      await safeEdit(ctx.chat.id, status.message_id, 'The file was copied, but its catalog record could not be loaded.');
      return;
    }

    const text = result.status === 'unverified'
      ? `TMDB found no confident match for <b>${h(result.parsedTitle || 'unknown title')}</b>${result.releaseYear ? ` (${result.releaseYear})` : ''}. Check the filename title and year, then retry.`
      : messages[result.status] ||
        `Could not index this upload (${h(result.status || 'unknown error')}).`;
    await safeEdit(ctx.chat.id, status.message_id, text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error || 'Unknown error');
    console.error('[private Telegram upload]', reason);
    await safeEdit(
      ctx.chat.id,
      status.message_id,
      `Upload failed: ${h(reason.replace(/\s+/g, ' ').slice(0, 240))}`,
    );
  }
});

bot.on('channel_post', async (ctx) => {
  const message = ctx.channelPost;
  const chatId = String(message?.chat?.id || '');
  try {
    const channels = await getAllChannels();
    const channel = channels.find((item) =>
      String(item.telegramChannelId || item.telegramChatId) === chatId &&
      item.enabled === true &&
      item.indexingEnabled !== false,
    );
    if (!channel) return;

    const filename = message.video?.file_name || message.document?.file_name || '';
    if (isCamOrTheaterPrint(message.caption, filename)) return;

    const urls = extractDdlProviderUrls(message);
    if (urls.length) {
      const outcomes = await ingestMessageLinks(message, {
        apiBaseUrl: BOT_INGEST_API_BASE_URL,
        botIngestKey: BOT_INGEST_KEY,
      });
      for (const outcome of outcomes) {
        if (outcome.error) {
          console.error(`[bot] channel link ingest failed for ${chatId}:${message.message_id}: ${outcome.error}`);
        } else if (outcome.result?.skipped) {
          console.warn(`[bot] skipped channel link in ${chatId}:${message.message_id}: ${outcome.result.reason}`);
        } else if (outcome.result) {
          console.log(`[bot] ingested channel link from ${chatId}:${message.message_id}: ${outcome.result.title}`);
        }
      }
    }

    const result = await indexBotApiChannelPost(message, channel, { tmdbApiKey: TMDB_KEY || '' });
    if (result.status === 'indexed') {
      console.log(`[bot] indexed channel post ${chatId}:${message.message_id} (${result.title})`);
    } else if (result.status === 'unverified') {
      console.log(`[bot] skipped unverified title in ${chatId}:${message.message_id}`);
    }
  } catch (error) {
    console.error(`[bot] channel post indexing failed for ${chatId}:${message?.message_id}:`, error?.message || error);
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
  try {
    const channels = await getAllChannels();
    const channel = channels.find((item) => String(item.telegramChannelId || item.telegramChatId) === chatId);
    if (!channel?.id) return ctx.reply('That channel is not approved for indexing.');
    const deleted = await deleteChannel(String(channel.id));
    await ctx.reply(deleted ? '✅ Channel removed from automatic scanning.' : '❌ Channel could not be removed.');
  } catch (error) {
    await ctx.reply(`❌ Could not remove channel: ${error?.message || 'Unknown error'}`);
  }
});

bot.command('removeunknown', async (ctx) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat.type !== 'private') {
    return ctx.reply('This command is only available to the configured bot owner in a private chat.');
  }

  const userId = String(ctx.from.id);
  const argument = (ctx.match || '').trim().toLowerCase();
  if (argument && argument !== 'confirm') {
    return ctx.reply('Usage: /removeunknown, then /removeunknown confirm to delete the previewed items.');
  }

  if (argument === 'confirm') {
    const pending = pendingUnknownMediaCleanup.get(userId);
    if (!pending || pending.expiresAt <= Date.now()) {
      pendingUnknownMediaCleanup.delete(userId);
      return ctx.reply('The preview is missing or expired. Run /removeunknown to review the current items.');
    }

    try {
      const deletedCount = await deleteUnverifiedMediaItems(pending.ids);
      const remainingCount = await countUnverifiedMediaItems();
      pendingUnknownMediaCleanup.delete(userId);
      await ctx.reply(
        `Removed ${deletedCount} unverified catalog item${deletedCount === 1 ? '' : 's'} and their linked sources and references.` +
        (remainingCount > 0
          ? ` ${remainingCount} unverified item${remainingCount === 1 ? ' remains' : 's remain'}; run /removeunknown again to review the next batch.`
          : ''),
      );
    } catch (error) {
      console.error('[remove unknown media]', error?.message || error);
      await ctx.reply(`Could not finish removing unverified media: ${error?.message || 'Unknown error'}. The preview is still available to retry.`);
    }
    return;
  }

  try {
    const totalCount = await countUnverifiedMediaItems();
    if (!totalCount) {
      pendingUnknownMediaCleanup.delete(userId);
      return ctx.reply('No catalog items without a valid TMDB ID were found.');
    }

    const items = await getUnverifiedMediaItems(UNKNOWN_MEDIA_CLEANUP_LIMIT);
    if (!items.length) {
      pendingUnknownMediaCleanup.delete(userId);
      return ctx.reply('No unverified catalog items remain.');
    }

    pendingUnknownMediaCleanup.set(userId, {
      ids: items.map((item) => item.id),
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
    const preview = items.slice(0, 20).map((item) => {
      const title = String(item.title || 'Untitled').replace(/[\r\n]+/g, ' ').slice(0, 100);
      const year = item.releaseYear ? ` (${item.releaseYear})` : '';
      return `- ${title}${year} [${item.mediaType || 'unknown type'}]`;
    }).join('\n');
    await ctx.reply(
      `Found ${totalCount} catalog item${totalCount === 1 ? '' : 's'} without a valid TMDB ID. ` +
      `This preview covers ${items.length}; only these will be deleted.\n\n${preview}` +
      (items.length > 20 ? `\n- and ${items.length - 20} more in this batch` : '') +
      (totalCount > items.length ? `\n\nThere are more than ${items.length} items; run this command again after confirming to review the next batch.` : '') +
      '\n\nThis permanently removes the selected catalog items and their linked sources and references. ' +
      'Send /removeunknown confirm within 10 minutes to continue, or /cancel to stop.',
    );
  } catch (error) {
    console.error('[preview unknown media]', error?.message || error);
    await ctx.reply(`Could not preview unverified media: ${error?.message || 'Unknown error'}`);
  }
});

bot.command('delete', async (ctx) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat.type !== 'private') {
    return ctx.reply('This command is only available to the configured bot owner in a private chat.');
  }

  const userId = String(ctx.from.id);
  const argument = (ctx.match || '').trim();
  if (!argument) {
    pendingMediaDeletion.delete(userId);
    return ctx.reply('Usage: /delete <title|id|all>. Review the preview and send /delete confirm to continue.');
  }
  if (argument.toLowerCase() === 'confirm') {
    const pending = pendingMediaDeletion.get(userId);
    if (!pending || pending.expiresAt <= Date.now()) {
      pendingMediaDeletion.delete(userId);
      return ctx.reply('The preview is missing or expired. Run /delete again to review the current catalog.');
    }

    try {
      const deletedCount = pending.all
        ? await deleteAllMediaItems()
        : Number(await deleteMediaItem(pending.ids[0]));
      pendingMediaDeletion.delete(userId);
      await ctx.reply(
        pending.all
          ? `Deleted ${deletedCount} catalog item${deletedCount === 1 ? '' : 's'} and cleared stored CDN links, Telegram file references, multipart records, and playback references. Users, channels, and bot settings were kept.`
          : deletedCount
            ? 'Movie/show and all stored streaming/CDN links, alternate URLs, Telegram file links, and playback references deleted.'
            : 'That catalog item was already deleted.',
      );
    } catch (error) {
      console.error('[delete media catalog]', error?.message || error);
      await ctx.reply(`Could not delete the catalog item${pending.all ? 's' : ''}: ${error?.message || 'Unknown error'}. The preview is still available to retry.`);
    }
    return;
  }

  pendingMediaDeletion.delete(userId);
  if (argument.toLowerCase() === 'all') {
    try {
      const { media, total } = await getOwnerMediaCatalogue({ page: 1, limit: 10 });
      if (!total) {
        pendingMediaDeletion.delete(userId);
        return ctx.reply('The media catalog is already empty.');
      }
      pendingMediaDeletion.set(userId, { all: true, expiresAt: Date.now() + 10 * 60 * 1000 });
      const preview = media.map((item) => {
        const title = String(item.title || 'Untitled').replace(/[\r\n]+/g, ' ').slice(0, 100);
        const year = item.releaseYear ? ` (${item.releaseYear})` : '';
        return `- ${title}${year} [${item.mediaType || 'unknown type'}]`;
      }).join('\n');
      return ctx.reply(
        `This will permanently delete all ${total} catalog item${total === 1 ? '' : 's'}, stored CDN links, Telegram file references, multipart records, and playback references.\n` +
        `Users, approved channels, and bot settings will not be deleted.\n\n${preview}` +
        (total > media.length ? `\n- and ${total - media.length} more` : '') +
        '\n\nSend /delete confirm within 10 minutes, or /cancel to stop.',
      );
    } catch (error) {
      console.error('[preview media catalog deletion]', error?.message || error);
      return ctx.reply(`Could not preview the media catalog: ${error?.message || 'Unknown error'}`);
    }
  }

  try {
    const item = await getMediaItemById(argument);
    if (item) {
      pendingMediaDeletion.set(userId, {
        all: false,
        ids: [item.id],
        expiresAt: Date.now() + 10 * 60 * 1000,
      });
      return ctx.reply(
        `Delete "${String(item.title || 'Untitled').replace(/[\r\n]+/g, ' ').slice(0, 120)}" [${item.mediaType || 'unknown type'}]? ` +
        'This also removes all stored streaming/CDN links, alternate URLs, Telegram file links, and playback references.\n\n' +
        'Send /delete confirm within 10 minutes, or /cancel to stop.',
      );
    }

    const { media, total } = await getOwnerMediaCatalogue({ page: 1, limit: 10, query: argument });
    if (!total) return ctx.reply(`No catalog item matched "${argument.slice(0, 100)}".`);
    if (total > 1) {
      const matches = media.map((item) => {
        const title = String(item.title || 'Untitled').replace(/[\r\n]+/g, ' ').slice(0, 80);
        return `- ${h(title)} [${h(item.mediaType || 'unknown type')}] — <code>${h(item.id)}</code>`;
      }).join('\n');
      return ctx.reply(
        `Found ${total} matching items. Use the ID of the exact item:\n\n${matches}` +
        (total > media.length ? `\n- and ${total - media.length} more` : ''),
        { parse_mode: 'HTML' },
      );
    }

    const [match] = media;
    pendingMediaDeletion.set(userId, {
      all: false,
      ids: [match.id],
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
    await ctx.reply(
      `Delete "${String(match.title || 'Untitled').replace(/[\r\n]+/g, ' ').slice(0, 120)}" [${match.mediaType || 'unknown type'}]? ` +
      'This also removes all stored streaming/CDN links, alternate URLs, Telegram file links, and playback references.\n\n' +
      'Send /delete confirm within 10 minutes, or /cancel to stop.',
    );
  } catch (error) {
    console.error('[preview media item deletion]', error?.message || error);
    await ctx.reply(`Could not look up that catalog item: ${error?.message || 'Unknown error'}`);
  }
});

bot.command('dl', async (ctx) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat.type !== 'private') {
    return ctx.reply('This command is only available to the configured bot owner in a private chat.');
  }

  const provider = (ctx.match || '').trim().toLowerCase();
  if (!/^[a-z0-9-]{1,50}$/.test(provider)) {
    return ctx.reply('Usage: /dl <provider>. Example: /dl vcloud');
  }
  if (!BOT_INGEST_KEY || !BOT_INGEST_API_BASE_URL) {
    return ctx.reply('Provider link refresh is not configured. Check BOT_INGEST_KEY and the bot ingest API URL.');
  }

  try {
    const result = await refreshProviderLinks(provider, {
      apiBaseUrl: BOT_INGEST_API_BASE_URL,
      botIngestKey: BOT_INGEST_KEY,
    });

    const failures = Array.isArray(result.failures) ? result.failures : [];
    const details = failures.slice(0, 5).map((failure) =>
      `- ${String(failure.reason || 'Could not refresh source').replace(/[\r\n]+/g, ' ').slice(0, 180)}`
    ).join('\n');
    await ctx.reply(
      `/dl ${provider} completed: ${result.updated || 0} links refreshed out of ${result.matched || 0}; ` +
      `${result.unchanged || 0} already current; ${result.failed || 0} failed; ` +
      `${result.deferred || 0} not attempted.\n` +
      'Original provider URLs were retained for future refreshes.' +
      (details ? `\n\n${details}` : ''),
    );
  } catch (error) {
    console.error('[provider link refresh]', error?.message || error);
    await ctx.reply(`Could not refresh ${provider} links: ${error?.message || 'Unknown error'}`);
  }
});

async function resolveRefreshSourcesTarget(ctx) {
  const argument = (ctx.match || '').trim();
  if (/^\d+$/.test(argument)) return { tmdbId: Number(argument) };
  if (/^[a-f\d]{24}$/i.test(argument)) return { mediaId: argument };
  const reply = ctx.message?.reply_to_message;
  if (!reply) return null;
  try {
    const reference = await findByTelegramMessage(String(reply.chat?.id), Number(reply.message_id));
    const sourceId = reference?.sourceId ? String(reference.sourceId) : '';
    const source = sourceId ? await getMediaSourceById(sourceId) : null;
    const mediaId = source?.mediaId ? String(source.mediaId) : '';
    const item = mediaId ? await getMediaItemById(mediaId) : null;
    if (item?.tmdbId) return { tmdbId: Number(item.tmdbId) };
    if (mediaId) return { mediaId };
  } catch (error) {
    console.error('[refresh target lookup]', error?.message || error);
  }
  const text = String(reply.text ?? reply.caption ?? '');
  const embedded = text.match(/(?:tmdb(?:%3D|=|\/(?:movie|tv)\/|[#:\s-])|themoviedb\.org\/(?:movie|tv)\/)(\d{2,12})/i);
  return embedded ? { tmdbId: Number(embedded[1]) } : null;
}

bot.command(['refreshsources', 'refreshsource'], async (ctx) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat.type !== 'private') {
    return ctx.reply('This command is only available to the configured bot owner in a private chat.');
  }
  if (!BOT_INGEST_KEY || !BOT_INGEST_API_BASE_URL) {
    return ctx.reply('Source refresh is not configured. Check BOT_INGEST_KEY and the bot ingest API URL.');
  }
  const target = await resolveRefreshSourcesTarget(ctx);
  if (!target) {
    return ctx.reply(
      'Usage: /refreshsources <tmdbId> — for example /refreshsources 1562642. ' +
      'You can also reply to a catalog post with /refreshsources to target that item.',
    );
  }
  await ctx.reply('Searching DDL index sites for fresh links. This can take a few minutes.');
  try {
    const result = await refreshMediaSources(target, {
      apiBaseUrl: BOT_INGEST_API_BASE_URL,
      botIngestKey: BOT_INGEST_KEY,
    });
    const title = String(result?.media?.title || 'unknown title').replace(/[\r\n]+/g, ' ').slice(0, 120);
    await ctx.reply(
      `Source refresh complete for "${title}": ${result.added || 0} added, ` +
      `${result.skipped || 0} skipped, ${result.failed || 0} failed.`,
    );
  } catch (error) {
    console.error('[media source refresh]', error?.message || error);
    await ctx.reply(`Could not refresh sources: ${error?.message || 'Unknown error'}`);
  }
});

bot.command(['removecam', 'removecamrip'], async (ctx) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat.type !== 'private') {
    return ctx.reply('This command is only available to the configured bot owner in a private chat.');
  }

  const userId = String(ctx.from.id);
  const argument = (ctx.match || '').trim().toLowerCase();
  if (argument && argument !== 'confirm') {
    return ctx.reply('Usage: /removecam, then /removecam confirm to delete the previewed sources.');
  }

  if (argument === 'confirm') {
    const pending = pendingCamMediaCleanup.get(userId);
    if (!pending || pending.expiresAt <= Date.now()) {
      pendingCamMediaCleanup.delete(userId);
      return ctx.reply('The preview is missing or expired. Run /removecam to review the sources.');
    }

    try {
      const deletedCount = await deleteCamOrTheaterPrintSources(pending.ids);
      pendingCamMediaCleanup.delete(userId);
      const remainingCount = await countCamOrTheaterPrintSources();
      await ctx.reply(
        `Removed ${deletedCount} CAM/theatrical-print source${deletedCount === 1 ? '' : 's'}.` +
        (remainingCount > 0
          ? ` ${remainingCount} matching source${remainingCount === 1 ? ' remains' : 's remain'}; run /removecam again to review the next batch.`
          : ' No matching sources remain.')
      );
    } catch (error) {
      console.error('[remove cam media sources]', error?.message || error);
      await ctx.reply(`Could not finish removing CAM/theatrical-print sources: ${error?.message || 'Unknown error'}. The preview is still available to retry.`);
    }
    return;
  }

  try {
    const totalCount = await countCamOrTheaterPrintSources();
    if (!totalCount) {
      pendingCamMediaCleanup.delete(userId);
      return ctx.reply('No CAM/theatrical-print sources were found.');
    }

    const sources = await getCamOrTheaterPrintSources(CAM_MEDIA_CLEANUP_LIMIT);
    if (!sources.length) {
      pendingCamMediaCleanup.delete(userId);
      return ctx.reply('No matching sources remain.');
    }

    pendingCamMediaCleanup.set(userId, {
      ids: sources.map((source) => source.id),
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
    const preview = sources.slice(0, 20).map((source) => {
      const name = String(source.originalFilename || source.label || source.quality || source.sourceReference || 'Unknown source')
        .replace(/[\r\n]+/g, ' ')
        .slice(0, 120);
      return `- ${name}`;
    }).join('\n');
    await ctx.reply(
      `Found ${totalCount} CAM/theatrical-print source${totalCount === 1 ? '' : 's'}; this preview covers ${sources.length}.\n\n${preview}` +
      (totalCount > sources.length ? `\n\nThere are more matching sources; run this command again after confirming to review the next batch.` : '') +
      '\n\nThis permanently removes only the matching mediaSources records, not catalog items or unrelated sources. ' +
      'Send /removecam confirm within 10 minutes to continue, or /cancel to stop.'
    );
  } catch (error) {
    console.error('[preview cam media sources]', error?.message || error);
    await ctx.reply(`Could not preview CAM/theatrical-print sources: ${error?.message || 'Unknown error'}`);
  }
});

bot.command(['scan', 'sync'], async (ctx) => {
  if (process.env.ENABLE_TELEGRAM_INDEXER === 'false') {
    return ctx.reply('Historical scanning is disabled. The bot still indexes new posts in approved channels.');
  }
  if (!Number.isSafeInteger(USERBOT_API_ID) || USERBOT_API_ID <= 0 || !USERBOT_API_HASH) {
    return ctx.reply(
      'The Bot API automatically indexes new posts. Historical /scan and /sync require the optional userbot; set TELEGRAM_API_ID and TELEGRAM_API_HASH, then use /login.',
    );
  }
  if (ctx.chat.type !== 'private') {
    return ctx.reply('Use /scan or /sync in a private chat to protect the indexing workflow.');
  }
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID) {
    return ctx.reply('This command is only available to the configured bot owner.');
  }

  try {
    const userbotSession = await loadUserbotSession(USERBOT_SESSION, USERBOT_SESSION_FILE, userbotSessionPersistence);
    if (!userbotSession) {
      return ctx.reply('The bot indexes new posts automatically. Use /login to enable optional userbot history scans.');
    }
    const command = ctx.message?.text?.split(/\s+/, 1)[0]?.split('@', 1)[0].toLowerCase();
    const jobType = command === '/sync' ? 'sync' : 'full';
    const channels = (await getAllChannels()).filter((channel) =>
      channel.id && channel.enabled === true && channel.indexingEnabled !== false,
    );
    if (!channels.length) {
      return ctx.reply('No channels are approved for scanning. Use /channels to find one, then /addchannel and forward a post or send its link, username, or ID.');
    }

    const activeJobs = await getIndexingJobs(500);
    const readyChannels = getAutoScanCandidates(channels, activeJobs);
    if (!readyChannels.length) {
      const activeCount = channels.length - readyChannels.length;
      return ctx.reply(
        `All ${activeCount} approved channel${activeCount === 1 ? ' already has' : 's already have'} a queued or running scan. ` +
        'Use /jobs or /scanstatus to check progress. /stopscan cancels queued jobs only; running jobs finish their current batch.',
      );
    }

    for (const channel of readyChannels) {
      await createIndexingJob(
        jobType === 'sync' ? createAutoScanJob(channel) : createFullScanJob(channel),
      );
    }

    const skipped = channels.length - readyChannels.length;

    await ctx.reply(
      `Queued a ${jobType === 'sync' ? 'sync' : 'full re-index'} for ${readyChannels.length} channel${readyChannels.length === 1 ? '' : 's'}.` +
      (skipped ? ` Skipped ${skipped} channel${skipped === 1 ? ' with' : 's with'} an active scan.` : '') +
      ' Use /jobs to check progress.',
    );
  } catch (error) {
    await ctx.reply(`Could not queue the indexing job: ${error?.message || 'Unknown error'}`);
  }
});

bot.command('scanstatus', async (ctx) => {
  if (ctx.chat.type !== 'private') return;
  const jobs = await getIndexingJobs(20);
  const activeJobs = jobs.filter((job) => ['queued', 'running'].includes(job.status));
  if (!activeJobs.length) return ctx.reply('No queued or running indexing jobs.');
  await ctx.reply(activeJobs.map((job) =>
    `${job.status} · ${String(job.id).slice(-8)} · processed ${job.totalProcessedMessages || 0} · discovered ${job.discoveredMediaCount || 0} · failed ${job.failedCount || 0}`,
  ).join('\n'));
});

bot.command('stopscan', async (ctx) => {
  if (ctx.chat.type !== 'private') return;
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID) {
    return ctx.reply('This command is only available to the configured bot owner.');
  }
  const jobs = await getIndexingJobs(100);
  const queuedJobs = jobs.filter((job) => job.status === 'queued');
  for (const job of queuedJobs) {
    await cancelIndexingJob(String(job.id));
  }
  await ctx.reply(
    queuedJobs.length
      ? `Cancelled ${queuedJobs.length} queued indexing job${queuedJobs.length === 1 ? '' : 's'}. A running job will finish its current batch.`
      : 'No queued indexing jobs to cancel.',
  );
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
        callback_data: stateSigned('jr', String(job.id).slice(-8), ctx).callback,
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

  const [link, ...titleParts] = (ctx.match || '').split('|');
  if (!link?.trim()) {
    return ctx.reply(
      'Usage:\n' +
      '/import https://t.me/<approved-channel> — queue its history for indexing (videos and external links)\n' +
      '/import https://t.me/c/<channel>/<message> | Movie title — import one private-channel video\n' +
      'Channel scans require an approved channel and an authorized userbot session.',
    );
  }

  let privatePost = null;
  try {
    privatePost = parsePrivateMessageLink(link.trim());
  } catch {
    const channelInput = parseChannelInput({ text: link.trim() });
    if (!channelInput) {
      return ctx.reply('Provide an approved channel link or a private-channel post link.');
    }
    if (titleParts.length) {
      return ctx.reply('A title override is only supported when importing one private-channel post.');
    }
    if (process.env.ENABLE_TELEGRAM_INDEXER !== 'true') {
      return ctx.reply('Channel history scans require ENABLE_TELEGRAM_INDEXER=true and the userbot session.');
    }

    const apiId = Number(process.env.TELEGRAM_API_ID);
    if (!Number.isSafeInteger(apiId) || apiId <= 0 || !process.env.TELEGRAM_API_HASH) {
      return ctx.reply('Set TELEGRAM_API_ID and TELEGRAM_API_HASH to scan channel history.');
    }

    const status = await ctx.reply('⏳ Checking channel approval and userbot access...');
    try {
      const chat = await ctx.api.getChat(channelInput);
      if (chat.type !== 'channel') {
        throw new Error('Provide a Telegram channel, not a group or user.');
      }

      const botAccount = await ctx.api.getMe();
      const botMember = await ctx.api.getChatMember(chat.id, botAccount.id);
      if (!['administrator', 'creator'].includes(botMember.status)) {
        throw new Error('Add the bot as an administrator and approve the channel with /addchannel first.');
      }

      const chatId = String(chat.id);
      const approvedChannel = getApprovedChannel(await getAllChannels(), chatId);
      if (!approvedChannel) {
        throw new Error('This channel is not approved. Add the bot as an administrator, then use /addchannel first.');
      }

      const userbotSession = await loadUserbotSession(
        USERBOT_SESSION,
        USERBOT_SESSION_FILE,
        userbotSessionPersistence,
      );
      if (!userbotSession) {
        throw new Error('Sign in with /login before scanning channel history.');
      }

      const activeJob = getActiveChannelJob(
        await getIndexingJobs(100),
        approvedChannel.id,
      );
      if (activeJob?.jobType === 'full') {
        await ctx.api.editMessageText(
          ctx.chat.id,
          status.message_id,
          `✅ A full history scan for <b>${h(approvedChannel.title || chat.title || 'approved channel')}</b> ` +
          `is already ${activeJob.status}. It will process supported videos and external HTTP(S) links. ` +
          'Use /jobs to check progress.',
          { parse_mode: 'HTML' },
        );
        return;
      }
      if (activeJob) {
        throw new Error(
          `A sync is already ${activeJob.status} for this channel. It may not include older history; ` +
          'wait for it to finish, then run /import again.',
        );
      }

      await createIndexingJob(createFullScanJob(approvedChannel));
      await ctx.api.editMessageText(
        ctx.chat.id,
        status.message_id,
        `✅ Queued a full history scan for <b>${h(approvedChannel.title || chat.title || 'approved channel')}</b>. ` +
        'Supported video posts and external HTTP(S) links in the channel will be processed. Use /jobs to check progress.',
        { parse_mode: 'HTML' },
      );
    } catch (error) {
      console.error('[approved-channel import]', error?.message || error);
      await ctx.api.editMessageText(
        ctx.chat.id,
        status.message_id,
        `❌ Import failed: ${error?.message || 'Unknown error'}`,
      );
    }
    return;
  }

  if (!privatePost) return;
  if (!MINI_APP_BASE) {
    return ctx.reply('Set PLAYER_URL before importing videos so Movi4u can create a playable link.');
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
const BYPASS_API_URL = (process.env.BYPASS_API_URL || 'https://api.betafiles.qzz.io')
  .replace(/\/(?:api\/bypass|api\/bypass\/|bypass\/?)?$/, '')
  .replace(/\/$/, '');
const BYPASS_API_KEY = process.env.BYPASS_API_KEY || '';
const TMDB_IMG_BASE  = 'https://image.tmdb.org/t/p/w500';
const bypassResponseCache = new Map();
const bypassInFlight = new Map();
let bypassFailureCount = 0;
let bypassCircuitOpenUntil = 0;
const BYPASS_CACHE_MS = Number(process.env.BYPASS_CACHE_MS || 5 * 60 * 1000);
const BYPASS_FAILURE_CACHE_MS = Number(process.env.BYPASS_FAILURE_CACHE_MS || 30 * 1000);
const BYPASS_CIRCUIT_FAILURES = Math.max(2, Number(process.env.BYPASS_CIRCUIT_FAILURES || 3));
const BYPASS_CIRCUIT_COOLDOWN_MS = Math.max(1000, Number(process.env.BYPASS_CIRCUIT_COOLDOWN_MS || 30 * 1000));

const FZBOT_API_BASE = (process.env.FZBYPASS_API_URL || '').replace(/\/$/, '');
const FZBOT_API_KEY = process.env.FZBYPASS_API_KEY || '';
const FZBOT_TIMEOUT_MS = Math.min(Math.max(Number(process.env.FZBYPASS_TIMEOUT_MS) || 45_000, 5_000), 120_000);

/**
 * Host labels that betafiles doesn't handle — route through fzbypass first,
 * matching the same set as FZ_PRIMARY_HOST_LABELS in bypassClient.ts.
 */
const FZ_PRIMARY_HOST_LABELS = new Set([
  'drivehub', 'extraflix', 'hubdrive', 'extralink',
  'linkshub', 'katlinks', 'hblinks', 'sharespark',
  'skymovieshd', 'toonworld4all', 'vegamoviez', 'hdhub4u',
  'hdwebmovies', 'bollyflix', 'filmyfly', '4khdhub',
  'nexdrive', 'gdflix', 'hubcloud',
  'movies4u', 'dudux', 'howblogs',
]);

function isFzPrimaryUrl(rawUrl) {
  try {
    const labels = new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, '').split('.');
    return labels.length >= 2 && FZ_PRIMARY_HOST_LABELS.has(labels[labels.length - 2]);
  } catch { return false; }
}

/**
 * Call fzbypass /bypass endpoint, normalise the result into the same shape as
 * callBypassApi's return value. Returns null on configuration missing.
 */
async function callFzBypassApi(url) {
  if (!FZBOT_API_BASE || !FZBOT_API_KEY) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('FZBypass request timed out.')), FZBOT_TIMEOUT_MS);
  if (typeof timer.unref === 'function') timer.unref();

  let response;
  try {
    response = await fetch(`${FZBOT_API_BASE}/bypass`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': FZBOT_API_KEY },
      body: JSON.stringify({ url }),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    console.warn(`[callFzBypassApi] fetch error: ${err?.message}`);
    return null;
  }
  clearTimeout(timer);

  let raw;
  try { raw = await response.json(); } catch { return null; }

  if (!response.ok || raw.ok !== true) return null;

  const resultRaw = typeof raw.result === 'string' ? raw.result : '';
  if (resultRaw.includes('No direct download links could be resolved')) return null;

  // Extract links — bare URLs on lines, then <a href="..."> anchors
  const urlSet = new Set();
  const links = [];

  for (const line of resultRaw.split('\n')) {
    const t = line.trim();
    if (t.startsWith('http')) urlSet.add(t);
  }

  const hrefRe = /<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let hm;
  while ((hm = hrefRe.exec(resultRaw)) !== null) {
    const u = hm[1];
    if (urlSet.has(u)) continue;
    urlSet.add(u);
    const preceding = resultRaw.slice(Math.max(0, hm.index - 400), hm.index);
    const boldLabels = [...preceding.matchAll(/<b\b[^>]*>([^<]{2,200})<\/b>/gi)];
    const boldLabel = boldLabels[boldLabels.length - 1]?.[1]?.replace(/&amp;/gi, '&').trim();
    const anchorLabel = hm[2].replace(/<[^>]*>/g, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
    links.push({
      url: u,
      name: boldLabel || anchorLabel || undefined,
      quality: (boldLabel || anchorLabel || '').match(/\b(?:2160p|4k|1440p|1080p|720p|480p|360p)\b/i)?.[0],
    });
  }

  if (links.length === 0 && urlSet.size === 0) return null;
  if (links.length === 0) links.push(...[...urlSet].map((u) => ({ url: u })));

  return { success: true, service: 'fzbypassbot', title: undefined, fileName: undefined, fileSize: undefined, links, executionTime: '' };
}

/**
 * Call the bypass API and return resolved links.
 */
async function callDuduxNative(rawUrl, signal = AbortSignal.timeout(20000)) {
  try {
    const pageUrl = new URL(rawUrl);
    const segment = pageUrl.pathname.split('/').filter(Boolean).at(-1);
    if (!segment) return null;
    const postResponse = await fetch(`${pageUrl.origin}/api/posts/${encodeURIComponent(segment)}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'Movi4uBot/1.0' },
      signal,
    });
    if (!postResponse.ok) return null;
    const post = await postResponse.json();
    const links = [];
    for (const file of Array.isArray(post.files) ? post.files : []) {
      if (!file?.id) continue;
      const mirror = file.hasR2Mirror === true ? 'r2' : file.hasPhotosMirror === true ? 'photos' : '';
      if (!mirror) continue;
      try {
        const downloadResponse = await fetch(`${pageUrl.origin}/api/downloads`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Origin: pageUrl.origin,
            Referer: pageUrl.toString(),
            'User-Agent': 'Mozilla/5.0 (compatible; Movi4uBot/1.0)',
          },
          body: JSON.stringify({ fileId: file.id, mirror }),
          signal: AbortSignal.timeout(20000),
        });
        if (!downloadResponse.ok) continue;
        const download = await downloadResponse.json();
        if (typeof download.url === 'string') {
          links.push({
            url: download.url,
            name: typeof file.downloadName === 'string' ? file.downloadName : undefined,
            fileName: typeof file.downloadName === 'string' ? file.downloadName : undefined,
            size: typeof file.sizeBytes === 'string' ? file.sizeBytes : undefined,
            quality: (typeof file.downloadName === 'string'
              ? file.downloadName.match(/\b(?:2160p|1440p|1080p|720p|480p|360p|4k)\b/i)?.[0]
              : undefined),
          });
        }
      } catch { /* try remaining mirrors/files */ }
    }
    if (!links.length) {
      const title = typeof post.title === 'string' ? post.title : undefined;
      return title
        ? { success: false, service: 'dudux', title, fileName: title, links: [] }
        : null;
    }
    return {
      success: true,
      service: 'dudux',
      title: typeof post.title === 'string' ? post.title : undefined,
      fileName: typeof post.title === 'string' ? post.title : undefined,
      links,
      executionTime: '',
    };
  } catch {
    return null;
  }
}

async function callBypassApi(url, force = false) {
  if (!BYPASS_API_KEY) throw new Error('BYPASS_API_KEY is not configured.');
  const normalizedUrl = String(url);
  const now = Date.now();
  if (!force) {
    const cached = bypassResponseCache.get(normalizedUrl);
    if (cached && cached.expiresAt > now) return cached.value;
  }
  if (bypassCircuitOpenUntil > now) {
    return { success: false, error: 'Bypass API circuit is open temporarily.', errorCode: 'circuit_open', service: 'unknown' };
  }
  if (bypassCircuitOpenUntil > 0 && bypassCircuitOpenUntil <= now) bypassCircuitOpenUntil = 0;

  const inflightKey = `${force ? 'force:' : 'normal:'}${normalizedUrl}`;
  const pending = bypassInFlight.get(inflightKey);
  if (pending) return pending;

  const request = (async () => {
    // Dudux has a public post API and signed download endpoint; use it before
    // external bypass services so Dudux links remain usable when those services are unavailable.
    let duduxMetadata = null;
    if (/^https?:\/\/[^/]*dudux\./i.test(normalizedUrl)) {
      const duduxResult = await callDuduxNative(normalizedUrl);
      if (duduxResult?.success) {
        if (!force) bypassResponseCache.set(normalizedUrl, { expiresAt: Date.now() + BYPASS_CACHE_MS, value: duduxResult });
        return duduxResult;
      }
      if (duduxResult?.title || duduxResult?.fileName) duduxMetadata = duduxResult;
    }

    // ── FZBypass first for DDL sites that betafiles doesn't handle ──────────
    if (isFzPrimaryUrl(normalizedUrl) && FZBOT_API_BASE && FZBOT_API_KEY) {
      try {
        const fzResult = await callFzBypassApi(normalizedUrl);
        if (fzResult?.success) {
          const result = mergeDuduxTitleMetadata(fzResult, duduxMetadata);
          if (!force) bypassResponseCache.set(normalizedUrl, { expiresAt: Date.now() + BYPASS_CACHE_MS, value: result });
          return result;
        }
        // fzbypass failed — fall through to betafiles below
      } catch (err) {
        console.warn(`[callBypassApi] fzbypass failed for ${normalizedUrl}: ${err?.message}`);
      }
    }

    const res = await fetch(`${BYPASS_API_URL}/bypass`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': BYPASS_API_KEY },
      body: JSON.stringify({ url: normalizedUrl, force }),
      signal: AbortSignal.timeout(35000),
    }).catch((error) => {
      bypassFailureCount += 1;
      if (bypassFailureCount >= BYPASS_CIRCUIT_FAILURES) {
        bypassCircuitOpenUntil = Date.now() + BYPASS_CIRCUIT_COOLDOWN_MS;
      }
      throw error;
    });
    const raw = await res.json().catch(() => ({}));
    if (!res.ok || raw.success === false || raw.ok === false) {
      bypassFailureCount += 1;
      if (bypassFailureCount >= BYPASS_CIRCUIT_FAILURES) {
        bypassCircuitOpenUntil = Date.now() + BYPASS_CIRCUIT_COOLDOWN_MS;
      }
      const failure = { success: false, error: raw.error || `HTTP ${res.status}`, errorCode: raw.error_code || 'upstream_error', service: raw.service };
      if (!force) bypassResponseCache.set(normalizedUrl, { expiresAt: Date.now() + BYPASS_FAILURE_CACHE_MS, value: failure });
      return failure;
    }
    bypassFailureCount = 0;
    const data = raw.data || {};
    const links = [];
    const rawLinks = data.links ?? raw.links ?? [];
    if (Array.isArray(rawLinks)) {
      for (const item of rawLinks) {
        if (typeof item === 'string') links.push({ url: item });
        else if (item?.url) {
          const fileName = item.file_name || item.fileName || item.filename;
          links.push({
            url: item.url,
            name: item.name || item.label || fileName,
            fileName,
            size: item.size ?? item.file_size,
            quality: item.quality || item.resolution,
          });
        }
      }
    } else if (typeof rawLinks === 'string') {
      links.push({ url: rawLinks });
    }
    const result = mergeDuduxTitleMetadata({
      success: true,
      service: raw.service || 'unknown',
      title: typeof raw.title === 'string' ? raw.title : undefined,
      fileName: data.file_name || data.fileName || data.filename || raw.file_name || raw.filename || raw.title || undefined,
      fileSize: data.file_size ?? data.fileSize ?? data.size ?? raw.file_size ?? raw.fileSize ?? raw.size ?? undefined,
      links,
      executionTime: raw.execution_time || '',
    }, duduxMetadata);
    if (!force) bypassResponseCache.set(normalizedUrl, { expiresAt: Date.now() + BYPASS_CACHE_MS, value: result });
    return result;
  })();
  bypassInFlight.set(inflightKey, request);
  try {
    return await request;
  } finally {
    bypassInFlight.delete(inflightKey);
  }
}

async function tmdbSaveSearch(title, preferredType, year) {
  const extracted = extractSaveTitle(String(title || ""));
  const cleanTitle = (extracted?.title || String(title || ""))
    .replace(/[\[(](?:19|20)\d{2}[\])].*$/u, "")
    .replace(/\s+(?:19|20)\d{2}\s*$/, "")
    .trim();
  if (!cleanTitle) return null;
  return findTmdbApproval(cleanTitle, {
    year,
    isSeries: preferredType === "tv" || extracted?.isSeries,
    apiKey: TMDB_KEY,
  });
}

async function generatePlaybackStreamUrl(mediaId, sourceId) {
  if (!PUBLIC_BASE_URL) return null;
  try {
    const response = await fetch(`${API_BASE_URL}/media/${encodeURIComponent(mediaId)}/playback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceId }),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) {
      console.warn(`[playback link] API returned HTTP ${response.status} for source ${sourceId}`);
      return null;
    }
    const playback = await response.json();
    if (typeof playback.streamUrl !== 'string') return null;
    return {
      url: new URL(playback.streamUrl, PUBLIC_BASE_URL).toString(),
      expiresAt: typeof playback.expiresAt === 'string' ? playback.expiresAt : null,
    };
  } catch (error) {
    console.warn('[playback link] Could not create a temporary stream link:', error?.message || error);
    return null;
  }
}

/**
 * Save bypass results directly to MongoDB (same process as the API server).
 * Does NOT require API_BASE_URL — calls DB functions directly.
 */
async function ingestToSite(inputUrl, { mediaType = 'movie', quality, language, force = false } = {}) {
  let inputHost = '';
  try {
    const labels = new URL(inputUrl).hostname.toLowerCase().replace(/\.$/, '').split('.');
    inputHost = labels.length >= 2 ? labels[labels.length - 2] : '';
  } catch { /* the existing bypass flow reports invalid URLs */ }

  if (inputHost === 'hubcloud' && BOT_INGEST_KEY) {
    const result = await ingestCatalogLink(inputUrl, {
      apiBaseUrl: BOT_INGEST_API_BASE_URL,
      botIngestKey: BOT_INGEST_KEY,
      mediaType,
      quality,
      language,
      force,
    });
    result.qualityDiscovery = await runAutoQualityDiscovery(
      result.media?.id,
      result.sources?.saved,
    );
    return result;
  }

  // ── 1. Bypass ──────────────────────────────────────────────────────────────
  const bypass = await callBypassApi(inputUrl, force);
  if (!bypass.success) {
    throw new Error(`Bypass failed (${bypass.service || 'unknown'}): ${bypass.error}`);
  }
  if (!bypass.links.length) {
    throw new Error(`Bypass returned no links for this URL (service: ${bypass.service}).`);
  }

  const releaseMetadata = [
    bypass.fileName,
    bypass.title,
    ...bypass.links.flatMap((link) => [link.fileName, link.name, link.quality]),
  ];
  if (isCamOrTheaterPrint(...releaseMetadata)) {
    throw new Error('Cam and theatrical-print releases are not added to the catalog.');
  }

  // ── 2. Auto-detect TMDB ───────────────────────────────────────────────────
  const rawCandidates = [
    saveTitleFromUrl(inputUrl),
    bypass.fileName,
    bypass.title,
    ...bypass.links.flatMap((link) => [link.fileName, link.name]),
  ].filter((value) => typeof value === 'string' && value.trim());

  const uniqueCandidates = [...new Set(rawCandidates)];
  let rawTitle = uniqueCandidates.find((candidate) => extractSaveTitle(candidate)) ?? null;
  const extracted = extractSaveTitle(rawTitle);
  let tmdbHit = null;
  let resolvedType = mediaType;

  for (const candidate of uniqueCandidates) {
    const candidateExtracted = extractSaveTitle(candidate);
    if (!candidateExtracted) continue;
    const preferredType = candidateExtracted.isSeries ? 'tv' : mediaType;
    const year = extractSaveYear(candidate);
    const found = await tmdbSaveSearch(candidateExtracted.title, preferredType, year);
    if (found?.hit?.id) {
      rawTitle = candidate;
      tmdbHit = found.hit;
      resolvedType = found.type;
      break;
    }
  }

  if (!tmdbHit?.id) {
    throw new Error('TMDB could not confidently match this title. Nothing was added to the catalog.');
  }

  const title = tmdbHit.title ?? tmdbHit.name ?? tmdbHit.original_title ?? tmdbHit.original_name;
  if (!title) throw new Error('TMDB returned no usable title. Nothing was added to the catalog.');
  const releaseYear =
    Number((tmdbHit.release_date ?? tmdbHit.first_air_date ?? '').slice(0, 4)) ||
    extractSaveYear(rawTitle);
  const posterPath = tmdbHit?.poster_path ? `${TMDB_IMG_BASE}${tmdbHit.poster_path}` : null;

  // ── 3. Upsert mediaItem ───────────────────────────────────────────────────
  let mediaItem = await getMediaItemByTmdbId(tmdbHit.id, resolvedType);
  if (!mediaItem) {
    try {
      mediaItem = await upsertMediaItem({
        tmdbId: tmdbHit.id,
        mediaType: resolvedType,
        title,
        releaseYear,
        posterPath,
        metadata: {
          overview: tmdbHit.overview ?? '',
          voteAverage: tmdbHit.vote_average ?? null,
          genreIds: tmdbHit.genre_ids ?? [],
          bypassService: bypass.service,
          ingestedAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        mediaItem = await getMediaItemByTmdbId(tmdbHit.id, resolvedType);
      } else {
        throw err;
      }
    }
  }

  if (!mediaItem?.id) throw new Error('Failed to save media item to database.');

  const mediaId = String(mediaItem.id);

  // ── 4. Save each link as a mediaSource ────────────────────────────────────
  const saved = [];
  const skipped = [];

  /**
   * Returns true if a URL can be streamed directly in a browser video player.
   */
  function isDirectlyStreamable(url) {
    let parsed;
    try { parsed = new URL(url); } catch { return false; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host.includes('googleusercontent.com') || host === 'drive.google.com') return false;
    if (host === 't.me' || host === 'telegram.me' || host === 'telegram.dog') return false;
    if (host.includes('gofile.io') && parsed.pathname.startsWith('/d/')) return false;
    if (host.includes('pixeldrain') && parsed.pathname.startsWith('/u/')) return false;
    return true;
  }

  /**
   * Returns true if a URL is an indirect hosting page that may resolve to a direct CDN URL.
   */
  function needsDeepResolve(url) {
    try {
      const parsed = new URL(url);
      const labels = parsed.hostname.toLowerCase().replace(/^www\./, '').split('.');
      const bypassHosts = new Set([
        'akirabox', 'buzzheavier', 'devuploads', 'dotflix', 'drivehub', 'drivenext',
        'driveseed', 'filebee', 'filepress', 'filesdl', 'fuckingfast', 'gdflix', 'gdshare', 'gofile',
        'hubcloud', 'hubdrive', 'howblogs', 'nexdrive', 'oladrive', 'pixeldrain', 'terabox',
        'tmbcloud', 'toxcloud', 'transfer', 'vcloud', 'vikingfile', 'wildshare', 'zdrive',
      ]);
      const hasMediaExtension = /\.(mkv|mp4|avi|mov|wmv|flv|webm|ts)(?:$|[?#])/i.test(url);
      if (!hasMediaExtension && labels.some(label => bypassHosts.has(label))) return true;
    } catch { /* ignore */ }
    return false;
  }

  const visitedBypassUrls = new Set();
  let bypassUrlCount = 0;
  async function deepResolve(url, depth = 0) {
    if (depth >= 5 || visitedBypassUrls.has(url) || bypassUrlCount >= 60) return [];
    visitedBypassUrls.add(url);
    bypassUrlCount++;
    const result = await callBypassApi(url, false);
    if (!result.success || !result.links.length) return [];

    const directLinks = [];
    for (const candidate of result.links) {
      if (bypassUrlCount >= 60 || visitedBypassUrls.has(candidate.url)) continue;
      if (needsDeepResolve(candidate.url)) {
        directLinks.push(...await deepResolve(candidate.url, depth + 1));
      } else if (isDirectlyStreamable(candidate.url)) {
        visitedBypassUrls.add(candidate.url);
        bypassUrlCount++;
        directLinks.push({ ...candidate, deepResolved: true });
      }
    }
    return directLinks;
  }

  const linksToSave = [];
  for (const link of bypass.links) {
    if (needsDeepResolve(link.url)) {
      try {
        const finalLinks = await deepResolve(link.url);
        if (!finalLinks.length) {
          skipped.push({ url: link.url, reason: 'No direct download link was found within the bounded bypass chain.' });
        } else {
          for (const finalLink of finalLinks) {
            linksToSave.push({
              ...link,
              ...finalLink,
              quality: finalLink.quality || link.quality,
              fileName: finalLink.fileName || link.fileName || bypass.fileName,
            });
          }
        }
      } catch (error) {
        skipped.push({ url: link.url, reason: error?.message || 'Further bypass failed.' });
      }
    } else {
      linksToSave.push(link);
    }
  }

  for (const link of linksToSave) {
    // Basic URL validation — must be http(s)
    let parsed;
    try { parsed = new URL(link.url); } catch { skipped.push({ url: link.url, reason: 'invalid URL' }); continue; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      skipped.push({ url: link.url, reason: 'not HTTP(S)' }); continue;
    }
    const existing = await findMediaSourceByReference('direct', link.url);

    const streamable = isDirectlyStreamable(link.url);
    const resolution = extractVideoQuality(link.quality, link.fileName, link.name, bypass.fileName);
    const qualityLabel = link.quality || resolution || quality || null;
    const fileSize = parseReportedFileSize(link.size) ??
      parseReportedFileSize(bypass.fileSize);
    const originalFilename = link.fileName ||
      (link.name && extractVideoContainer(link.name) ? link.name : undefined) ||
      (bypass.fileName && extractVideoContainer(bypass.fileName) ? bypass.fileName : undefined) ||
      null;
    const container = extractVideoContainer(originalFilename, link.name);
    if (existing) {
      const changes = {};
      if (!existing.originUrl && inputUrl) changes.originUrl = inputUrl;
      if (qualityLabel && existing.quality !== qualityLabel) changes.quality = qualityLabel;
      if (resolution && existing.resolution !== resolution) changes.resolution = resolution;
      if (fileSize && Number(existing.fileSize) !== fileSize) changes.fileSize = fileSize;
      if (container && existing.container !== container) changes.container = container;
      if (originalFilename && existing.originalFilename !== originalFilename) changes.originalFilename = originalFilename;
      if (!existing.label && link.name) changes.label = link.name;
      if (streamable !== undefined && existing.streamable !== streamable) changes.streamable = streamable;
      if (Object.keys(changes).length) await updateMediaSource(String(existing.id), changes);
      if (streamable === true) {
        await persistRenewedSourceLink({
          source: existing,
          sourceReference: link.url,
          originUrl: inputUrl,
          updateSource: updateMediaSource,
          isDuplicateKeyError,
        });
      }
      const playbackLink = await generatePlaybackStreamUrl(mediaId, String(existing.id));
      const streamUrl = playbackLink?.url || null;
      saved.push({ id: existing.id, url: link.url, streamUrl, quality: qualityLabel, resolution, container, originalFilename, fileSize, duplicate: true }); continue;
    }

    const equivalent = await findDuplicateMediaSource({
      mediaId,
      provider: 'direct',
      quality: qualityLabel,
      resolution,
      language: language ?? null,
      fileSize,
      container,
      originalFilename,
      isSeries: resolvedType === 'tv',
    });
    if (equivalent) {
      skipped.push({ url: link.url, reason: 'matching media metadata already indexed' });
      if (streamable === true) {
        const persisted = await persistRenewedSourceLink({
          source: equivalent,
          sourceReference: link.url,
          originUrl: inputUrl,
          updateSource: updateMediaSource,
          isDuplicateKeyError,
        });
        if (!persisted) {
          console.warn(`[bypass refresh] Refreshed URL already belongs to another source: ${link.url}`);
        }
      }
      const playbackLink = await generatePlaybackStreamUrl(mediaId, String(equivalent.id));
      const streamUrl = playbackLink?.url || null;
      saved.push({
        id: equivalent.id,
        url: link.url,
        streamUrl,
        quality: equivalent.quality ?? qualityLabel,
        resolution: equivalent.resolution ?? resolution,
        container: equivalent.container ?? container,
        originalFilename: equivalent.originalFilename ?? originalFilename,
        fileSize: equivalent.fileSize ?? fileSize,
        duplicate: true,
      });
      continue;
    }

    try {
      const source = await createMediaSource({
        mediaId,
        provider: 'direct',
        sourceType: parsed.protocol === 'https:' ? 'direct_https' : 'direct_http',
        sourceReference: link.url,
        originUrl: inputUrl,                          // original bypass page URL for auto-refresh
        label: link.name ?? qualityLabel ?? null,
        quality: qualityLabel,
        resolution,
        language: language ?? null,
        container,
        originalFilename,
        mimeType: null,
        fileSize,
        duration: null,
        isActive: true,
        isAvailable: true,
        status: 'available',
        supportsRange: false,
        streamable,                                   // false for download-only links like gofile pages
        expiresAt: null,
        audioLanguages: [],
        subtitleLanguages: [],
        format: null,
        resolution: null,
      });
      if (source) {
        const playbackLink = await generatePlaybackStreamUrl(mediaId, String(source.id));
        const streamUrl = playbackLink?.url || null;
        saved.push({ id: source.id, url: link.url, streamUrl, quality: qualityLabel, resolution, container, originalFilename, fileSize, duplicate: false });
      }
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        const dup = await findMediaSourceByReference('direct', link.url);
        saved.push({ id: dup?.id, url: link.url, duplicate: true });
      } else {
        skipped.push({ url: link.url, reason: err?.message || 'db error' });
      }
    }
  }

  const result = {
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
  result.qualityDiscovery = await runAutoQualityDiscovery(mediaId, saved);
  return result;
}

async function runAutoQualityDiscovery(mediaId, savedSources) {
  if (!mediaId || !Array.isArray(savedSources) || !savedSources.some((source) => !source.duplicate)) {
    return null;
  }

  try {
    const catalogSources = await getMediaSourcesByMediaId(String(mediaId));
    return await discoverAdditionalQualities(String(mediaId), catalogSources, {
      apiBaseUrl: BOT_INGEST_API_BASE_URL,
      botIngestKey: BOT_INGEST_KEY,
    });
  } catch (error) {
    const reason = error?.message || 'Unknown source discovery error.';
    console.warn(`[quality discovery] ${reason}`);
    return { status: 'failed', error: reason };
  }
}

function appendQualityDiscoveryMessage(message, qualityDiscovery) {
  if (!qualityDiscovery) return message;
  if (qualityDiscovery.status === 'completed') {
    message += `\n🔎 <b>Other qualities:</b> ${qualityDiscovery.added} added`;
    if (qualityDiscovery.failed) message += ` · ${qualityDiscovery.failed} failed`;
    if (!qualityDiscovery.added && !qualityDiscovery.failed) message += ' · no new matches';
  } else if (qualityDiscovery.status === 'skipped') {
    message += '\n🔎 Catalog already has multiple qualities; no extra search needed.';
  } else {
    message += `\n⚠️ <b>Other-quality search failed:</b> ${h(String(qualityDiscovery.error || 'Unknown error').slice(0, 250))}`;
  }
  return message;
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

  const status = await ctx.reply('⏳ Saving link and searching for other qualities...');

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
    msg = appendQualityDiscoveryMessage(msg, result.qualityDiscovery);
    const streamLinks = sources.saved.filter((source) => source.streamUrl).slice(0, 5);
    if (streamLinks.length) {
      msg += `\n\n<b>Streaming links:</b>`;
      streamLinks.forEach((source, index) => {
        msg += `\n${index + 1}. ${h(source.quality || 'Available')} — <code>${h(source.streamUrl)}</code>`;
      });
    }

    const keyboard = [];
    for (const source of streamLinks) {
      if (!source.id) continue;
      keyboard.push([{
        text: `🔄 New ${String(source.quality || 'stream').slice(0, 20)} link`,
        callback_data: signed('st', String(source.id), ctx),
      }]);
    }
    if (media.tmdbId) {
      const watchUrl = createMiniAppWatchUrl(MINI_APP_BASE, media);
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
    callback_data: stateSigned('pg', String(group.id || '').slice(-8), ctx).callback,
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
      // ── On-demand fetch: nothing in local catalog — try to fetch it ──────────
      const fzUrl = process.env.BYPASS_API_URL ? process.env.FZBYPASS_API_URL : '';
      const fzKey = process.env.FZBYPASS_API_KEY || '';
      const apiBase = (process.env.API_BASE_URL || '').replace(/\/$/, '');

      if (fzUrl && fzKey && apiBase && TMDB_KEY) {
        const fetchMsg = await ctx.reply('⏳ Searching…');
        try {
          // TMDB search to get tmdbId
          const tmdbUrl = `${TMDB_BASE}/search/multi?api_key=${TMDB_KEY}&query=${encodeURIComponent(query)}&language=en-US&page=1`;
          const tmdbRes = await fetch(tmdbUrl, { signal: AbortSignal.timeout(10000) });
          const tmdbData = tmdbRes.ok ? await tmdbRes.json() : null;
          const hit = (tmdbData?.results || []).find(r => r.media_type === 'movie' || r.media_type === 'tv');

          if (hit?.id) {
            const type = hit.media_type;
            const title = hit.title ?? hit.name ?? query;
            const year = (hit.release_date ?? hit.first_air_date ?? '').slice(0, 4);

            // on-demand is now synchronous — single request, no polling
            const odRes = await fetch(
              `${apiBase}/on-demand?tmdbId=${hit.id}&type=${type}&title=${encodeURIComponent(title)}&year=${year}`,
              { signal: AbortSignal.timeout(90000) }
            );
            const odData = await odRes.json();
            try { await bot.api.deleteMessage(ctx.chat.id, fetchMsg.message_id); } catch (_) {}

            if (odData.status === 'found') {
              const refreshed = await getIndexedMedia({ query, page: 1, limit: 10 });
              const refreshedKeyboard = buildSignedIndexedKeyboard(refreshed.results, ctx);
              if (refreshedKeyboard) {
                const nav = [];
                if (refreshed.totalPages > 1) nav.push({ text: 'Next ▶', callback_data: signed('s', `${sessionId}:2`, ctx) });
                if (nav.length) refreshedKeyboard.push(nav);
                await ctx.reply(`🔎 <b>Search: ${h(query)}</b>\nPage 1/${refreshed.totalPages}`, {
                  parse_mode: 'HTML', reply_markup: { inline_keyboard: refreshedKeyboard },
                });
                return;
              }
            }
          } else {
            try { await bot.api.deleteMessage(ctx.chat.id, fetchMsg.message_id); } catch (_) {}
          }
        } catch (err) {
          console.warn('[/search on-demand]', err?.message);
          try { await bot.api.deleteMessage(ctx.chat.id, fetchMsg.message_id); } catch (_) {}
        }
      }

      // Nothing found even after on-demand attempt
      const suggestions = await suggestIndexedMedia(query, 5).catch(() => []);
      const suggestionText = suggestions.length
        ? `\nDid you mean: ${suggestions.map((item) => item.title).join(', ')}`
        : '';
      await ctx.reply(`No results found for "<b>${h(query)}</b>".${suggestionText}`, { parse_mode: 'HTML' });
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

bot.command('filters', async (ctx) => {
  const sessionId = await createSearchSession(ctx, '');
  const filterCallback = (kind, value) => signed('ft', `${sessionId}:${kind}:${value}`, ctx);
  await ctx.reply('Choose filters. Filters can be combined in search filter menus:', {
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
          { text: 'x265', callback_data: filterCallback('tag', 'x265') },
          { text: 'x264', callback_data: filterCallback('tag', 'x264') },
          { text: 'AV1', callback_data: filterCallback('tag', 'av1') },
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
        [
          { text: 'Remove tag', callback_data: filterCallback('remove', 'tag') },
        ],
      ],
    },
  });
});

// ── Forwarded links: send embedded or multi-link messages to the ingest API ──
bot.on('message', async (ctx, next) => {
  if (!OWNER_ID || String(ctx.from?.id) !== OWNER_ID || ctx.chat?.type !== 'private') {
    return next();
  }

  const message = ctx.message;
  const urls = extractDdlProviderUrls(message);
  const text = String(message.text ?? message.caption ?? '').trim();
  const entities = message.entities ?? message.caption_entities ?? [];
  const containsEmbeddedLink = entities.some((entity) =>
    entity.type === 'text_link' || entity.className === 'MessageEntityTextUrl',
  );
  const startsWithUrl = /^https?:\/\//i.test(text.split(/\s+/, 1)[0] || '');
  if (!urls.length || (startsWithUrl && urls.length === 1 && !containsEmbeddedLink)) {
    return next();
  }

  const status = await ctx.reply(`⏳ Sending ${urls.length} link(s) to the API…`);
  const outcomes = await ingestMessageLinks(message, {
    apiBaseUrl: BOT_INGEST_API_BASE_URL,
    botIngestKey: BOT_INGEST_KEY,
  });

  const succeeded = outcomes.filter((outcome) => outcome.result && !outcome.result.skipped).length;
  const skipped = outcomes.filter((outcome) => outcome.result?.skipped).length;
  const failed = outcomes.filter((outcome) => outcome.error).length;
  let response =
    `<b>Link processing complete</b>\n` +
    `Processed ${outcomes.length}: ${succeeded} succeeded, ${skipped} skipped, ${failed} failed.\n\n`;
  let shown = 0;
  for (const outcome of outcomes) {
    const host = new URL(outcome.url).hostname;
    let detail;
    if (outcome.error) {
      detail = `❌ <b>${h(host)}</b> — ${h(outcome.error.slice(0, 240))}`;
    } else if (outcome.result.skipped) {
      detail = `⚠️ <b>${h(host)}</b> — ${h(outcome.result.reason)}`;
    } else {
      detail =
        `✅ <b>${h(host)}</b> — ${h(outcome.result.title)}` +
        ` (${h(outcome.result.bypassService)})`;
    }
    if (response.length + detail.length + 1 > 3800) break;
    response += `${detail}\n`;
    shown++;
  }
  if (shown < outcomes.length) {
    response += `…and ${outcomes.length - shown} more result(s).`;
  }

  await ctx.api.editMessageText(ctx.chat.id, status.message_id, response, {
    parse_mode: 'HTML',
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

  const status = await ctx.reply('⏳ Saving link and searching for other qualities…', { parse_mode: 'HTML' });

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
    msg = appendQualityDiscoveryMessage(msg, result.qualityDiscovery);

    const keyboard = [];
    const streamSources = sources.saved.filter((source) => source.streamUrl && source.id).slice(0, 5);
    for (const source of streamSources) {
      keyboard.push([{
        text: `🔄 New ${String(source.quality || 'stream').slice(0, 20)} link`,
        callback_data: signed('st', String(source.id), ctx),
      }]);
    }
    if (media.tmdbId && MINI_APP_BASE) {
      const watchUrl = createMiniAppWatchUrl(MINI_APP_BASE, media);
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
    if (!await consumeTelegramCallbackNonce(`ft:${data}`)) {
      await ctx.editMessageText('This callback was already used.');
      return;
    }
    const parts = payload.split(':');
    const [sessionId, kind, value] = parts.length === 3 ? parts : [null, parts[0], parts[1]];
    if (!['type', 'quality', 'language', 'year', 'season', 'episode', 'release', 'source', 'tag', 'clear', 'remove'].includes(kind)) {
      await ctx.editMessageText('Invalid filter.');
      return;
    }
    if (kind === 'clear') {
      if (sessionId) await updateTelegramSearchSession(sessionId, { filters: {} }).catch(() => null);
      await ctx.editMessageText('All filters cleared.');
      return;
    }
    if (kind === 'remove') {
      if (!['type', 'quality', 'language', 'year', 'season', 'episode', 'release', 'source', 'tag'].includes(value)) {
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
      tag: ['x265', 'x264', 'hevc', 'av1', 'web-dl', 'webrip', 'bluray'],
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
    if (kind === 'tag') options.tag = value;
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
    const parts = payload.split(':');
    const suffix = parts[0];
    const expiresAt = Number(parts[1]);
    const nonce = parts[2];
    if (!/^\d+$/.test(String(expiresAt)) || expiresAt < Date.now() || !nonce || !await consumeTelegramCallbackNonce(nonce)) {
      await ctx.reply('This callback has expired or was already used.');
      return;
    }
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
    const parts = payload.split(':');
    const suffix = parts[0];
    const expiresAt = Number(parts[1]);
    const nonce = parts[2];
    if (!/^\d+$/.test(String(expiresAt)) || expiresAt < Date.now() || !nonce || !await consumeTelegramCallbackNonce(nonce)) {
      await ctx.reply('This callback has expired or was already used.');
      return;
    }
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

  if (data.startsWith('dl_')) {
    const sourceId = validSigned(data, 'dl', ctx);
    if (!sourceId || !/^[a-zA-Z0-9]+$/.test(sourceId)) {
      await ctx.reply('Invalid or unauthorized file request.');
      return;
    }
    try {
      const result = await forwardIndexedTelegramFile({
        sourceId,
        chatId,
        chatType: ctx.chat?.type,
        api: ctx.api,
      });
      const messages = {
        private_chat_required: 'Open this result in a private chat with the bot to receive the file.',
        source_not_found: 'This Telegram source is no longer available.',
        source_unavailable: 'This Telegram source is disabled, expired, or unavailable.',
        invalid_reference: 'This Telegram source reference is invalid.',
        channel_not_approved: 'This file is not from an active approved channel.',
      };
      if (result.status !== 'sent') {
        await ctx.reply(messages[result.status] || 'The Telegram file could not be sent.');
      }
    } catch (error) {
      console.error('[telegram file delivery]', error?.message || error);
      await ctx.reply('Telegram could not forward this file. Check that the source channel is accessible and forwarding is allowed.');
    }
    return;
  }

  if (data.startsWith('st_')) {
    const sourceId = validSigned(data, 'st', ctx);
    if (!sourceId || !/^[a-zA-Z0-9]+$/.test(sourceId)) {
      await ctx.reply('Invalid or unauthorized stream request.');
      return;
    }
    if (ctx.chat?.type !== 'private') {
      await ctx.reply('Create stream links in a private chat with the bot.');
      return;
    }
    try {
      const source = await getMediaSourceById(sourceId);
      if (!source?.mediaId || source.isActive === false) {
        await ctx.reply('This source is no longer available.');
        return;
      }
      if (source.provider === 'direct') {
        const playbackLink = await generatePlaybackStreamUrl(String(source.mediaId), sourceId);
        if (!playbackLink?.url) {
          await ctx.reply('Could not renew this stream. Re-add the original provider page with /save if its link has expired.');
          return;
        }
        await ctx.reply(
          `Fresh temporary stream link${playbackLink.expiresAt ? ` (expires ${h(playbackLink.expiresAt)})` : ''}:\n<code>${h(playbackLink.url)}</code>`,
          {
            parse_mode: 'HTML',
            reply_markup: { inline_keyboard: [[{ text: '▶️ Open stream', url: playbackLink.url }]] },
          },
        );
        return;
      }
      if (source.provider !== 'telegram') {
        await ctx.reply('This source type cannot be streamed by the bot.');
        return;
      }
      if (process.env.ENABLE_TELEGRAM_STREAMING !== 'true') {
        await ctx.reply('Telegram streaming is disabled. Enable ENABLE_TELEGRAM_STREAMING and configure the optional userbot first.');
        return;
      }
      const reference = parseTelegramFileReference(source.sourceReference);
      const channelApproved = reference && (await getAllChannels()).some((channel) =>
        String(channel.telegramChannelId || channel.telegramChatId) === reference.chatId &&
        channel.enabled === true &&
        channel.indexingEnabled !== false,
      );
      if (
        !channelApproved ||
        source.isActive === false ||
        source.isAvailable === false ||
        (source.expiresAt && new Date(String(source.expiresAt)).getTime() <= Date.now())
      ) {
        await ctx.reply('This file is not available from an active approved channel.');
        return;
      }
      const playbackLink = await generatePlaybackStreamUrl(String(source.mediaId), sourceId);
      if (!playbackLink?.url) {
        await ctx.reply('Could not create a stream link. Check that the API is public and the userbot session is configured.');
        return;
      }
      await ctx.reply(
        `Temporary signed stream link${playbackLink.expiresAt ? ` (expires ${h(playbackLink.expiresAt)})` : ''}:\n<code>${h(playbackLink.url)}</code>`,
        {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [[{ text: '▶️ Open stream', url: playbackLink.url }]] },
        },
      );
    } catch (error) {
      console.error('[telegram stream link]', error?.message || error);
      await ctx.reply('Could not create a stream link. Check the API and userbot streaming configuration.');
    }
    return;
  }

  if (data.startsWith('idx_')) {
    const mediaId = validSigned(data, 'idx', ctx);
    if (!mediaId || !/^[a-zA-Z0-9]+$/.test(mediaId)) {
      await ctx.reply('Invalid or unauthorized callback.');
      return;
    }
    await sendIndexedMediaDetail(ctx, mediaId);
    return;
  }

  if (data.startsWith('indexed_') || data.startsWith('imdb_') || data.startsWith('genre_') ||
      /^(movie|tv|sr|br|fl)_/.test(data)) {
    await ctx.reply('This callback is obsolete or unsupported.');
    return;
  }

});

// ── Bot error handler ─────────────────────────────────────────────────────────
bot.catch((err) => {
  const msg = sanitizeTelegramErrorMessage(err, TOKEN);
  if (msg.includes('404') || msg.includes('401')) {
    console.error('[Bot] Invalid token or bot not found. Check TELEGRAM_BOT_TOKEN.');
  } else if (msg.includes('409')) {
    console.error('[Bot] Conflict — another instance is running. Stop it first.');
  } else {
    console.error('[Bot Error]', msg);
  }
});

const allBotCommands = [
  { command: 'start',          description: '▶️ Start Movi4u' },
  { command: 'help',           description: '❓ How to use Movi4u' },
  { command: 'web',            description: '🌐 Open Movi4u in a browser' },
  { command: 'search',         description: '🔎 Search indexed media' },
  { command: 'parts',          description: '🧩 Inspect multipart releases' },
  { command: 'filters',        description: '🎛️ Choose search filters' },
  { command: 'login',          description: '🔐 Connect Telegram account (owner)' },
  { command: 'account',        description: '👤 Show connected Telegram account (owner)' },
  { command: 'cancel',         description: '✖️ Cancel pending owner operation' },
  { command: 'logout',         description: '🚪 Disconnect Telegram account (owner)' },
  { command: 'channels',       description: '📡 List indexed channels (owner)' },
  { command: 'addchannel',     description: '➕ Approve a channel (owner)' },
  { command: 'removechannel',  description: '➖ Remove an approved channel (owner)' },
  { command: 'removeunknown',  description: '🗑️ Remove unverified catalog items (owner)' },
  { command: 'delete',         description: '🗑️ Delete a catalog item or clear the catalog (owner)' },
  { command: 'removecam',      description: '🎬 Remove CAM/theatrical-print sources (owner)' },
  { command: 'removecamrip',   description: '🎬 Remove CAM/theatrical-print sources alias (owner)' },
  { command: 'scan',           description: '🔄 Start indexing scan (owner)' },
  { command: 'sync',           description: '🔄 Queue new channel messages (owner)' },
  { command: 'scanstatus',     description: '📊 Show scan progress (owner)' },
  { command: 'stopscan',       description: '🛑 Stop indexing scan (owner)' },
  { command: 'jobs',           description: '📋 View indexing jobs (owner)' },
  { command: 'import',         description: '📤 Import private-channel video (owner)' },
  { command: 'addmovie',       description: '➕ Add an authorized movie reference (owner)' },
  { command: 'save',           description: '📥 Index a direct URL (owner)' },
  ...(OWNER_ID ? [{ command: 'watch', description: '👁 Manage site watchers (owner)' }] : []),
  { command: 'groupsettings',  description: '⚙️ Configure group settings' },
  { command: 'groupsearch',    description: '🔎 Configure group search' },
  { command: 'forcesub',       description: '📢 Configure force-subscription (owner)' },
];

async function registerBotCommands() {
  await bot.api.setMyCommands(allBotCommands);
  if (OWNER_ID && /^\d+$/.test(OWNER_ID)) {
    await bot.api.setMyCommands(allBotCommands, {
      scope: { type: 'chat', chat_id: Number(OWNER_ID) },
    });
  }
}

try {
  await registerBotCommands();
} catch (error) {
  console.error('[setMyCommands]', sanitizeTelegramErrorMessage(error, TOKEN));
}

// ── Start with concurrent runner ──────────────────────────────────────────────
// @grammyjs/runner processes multiple updates concurrently (unlike the default
// sequential long-polling), so many users are served simultaneously without blocking.
let lastPollingErrorLogAt = 0;
const getUpdates = bot.api.getUpdates.bind(bot.api);
bot.api.getUpdates = async (...args) => {
  try {
    return await getUpdates(...args);
  } catch (error) {
    const now = Date.now();
    if (now - lastPollingErrorLogAt >= 30_000) {
      lastPollingErrorLogAt = now;
      const code = error?.error?.code ?? error?.code;
      console.error('[grammY runner] Polling failed; retrying', {
        networkCode: typeof code === 'string' && /^[A-Z0-9_-]{1,32}$/.test(code) ? code : undefined,
        telegramErrorCode: Number.isInteger(error?.error_code) ? error.error_code : undefined,
      });
    }
    throw error;
  }
};
const runner = run(bot, { runner: { silent: true } });
const stopSiteWatcherLoop = startSiteWatcherLoop(async (post) => {
  const mediaType = /\b(?:s\d{1,2}\s*e\d{1,2}|season\s+\d+|episode\s+\d+)\b/i.test(`${post.title} ${post.url}`)
    ? 'tv'
    : 'movie';
  return ingestToSite(post.url, { mediaType });
});

let botShutdownStarted = false;
async function shutdownBot(signal) {
  if (botShutdownStarted) return;
  botShutdownStarted = true;
  stopSiteWatcherLoop();
  await runner.stop().catch((error) => console.error('[bot shutdown]', error?.message || error));
  if (userbotClientPromise) {
    await Promise.resolve(userbotClientPromise)
      .then((client) => client.disconnect())
      .catch(() => {});
  }
  await releaseTelegramUserbotLease();
  await disconnectMongo();
  console.log(`[bot] ${signal} shutdown`);
  process.exit(0);
}

process.once('SIGINT', () => void shutdownBot('SIGINT'));
process.once('SIGTERM', () => void shutdownBot('SIGTERM'));

console.log('🎬 Movi4u is running with concurrent update processing!');
