import { createHash } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { getMongoDb } from "@workspace/db/mongo";

const DEFAULT_INTERVAL_MINUTES = 10;
const MIN_INTERVAL_MINUTES = 1;
const MAX_INTERVAL_MINUTES = 1440;
const MAX_POSTS_PER_POLL = 5;
const MAX_RETRY_BACKOFF_MS = 24 * 60 * 60 * 1000;
const MAX_INDEX_BYTES = 1024 * 1024;
const POLL_LOOP_INTERVAL_MS = 15_000;

function isLocalTestHost(hostname) {
  return hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".test");
}

export function normalizeSiteWatchUrl(rawUrl, {
  nodeEnv = process.env.NODE_ENV,
} = {}) {
  let url;
  try {
    url = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("Provide a valid site URL.");
  }

  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  const isProduction = nodeEnv === "production";
  if (url.protocol !== "https:" && (isProduction || url.protocol !== "http:" || !isLocalTestHost(hostname))) {
    throw new Error("Watch URLs must use HTTPS; HTTP is allowed only for local test hosts.");
  }
  if (isProduction && isLocalTestHost(hostname)) {
    throw new Error("Local and reserved test hosts cannot be watched in production.");
  }
  const ipAddress = hostname.replace(/^\[|\]$/g, "");
  if (isIP(ipAddress) && !isPublicIp(ipAddress) && !( !isProduction && isLocalTestHost(hostname))) {
    throw new Error("Private or reserved IP addresses cannot be watched.");
  }
  if (url.username || url.password || url.search) {
    throw new Error("Watch URLs cannot contain credentials or query parameters.");
  }

  url.hash = "";
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
  return url.toString();
}

export function getSiteWatcherUrl(watcher) {
  if (typeof watcher?.siteUrl === "string" && watcher.siteUrl) return watcher.siteUrl;
  return typeof watcher?._id === "string" ? watcher._id : "";
}

function isPublicIpv4(address) {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [a, b, c] = octets;
  return !(
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 168)) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 198 && (b === 18 || b === 19 || b === 51)) ||
    (a === 203 && b === 0 && c === 113)
  );
}

function isPublicIpv6(address) {
  const normalized = address.toLowerCase();
  const mappedIpv4 = normalized.match(/::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mappedIpv4) return isPublicIpv4(mappedIpv4[1]);
  const firstGroup = Number.parseInt(normalized.split(":")[0] || "0", 16);
  return firstGroup >= 0x2000 && firstGroup <= 0x3fff &&
    !normalized.startsWith("2001:db8:");
}

function isPublicIp(address) {
  const version = isIP(address);
  return version === 4 ? isPublicIpv4(address) : version === 6 ? isPublicIpv6(address) : false;
}

async function assertPublicSiteDestination(url, lookupImpl = dnsLookup, nodeEnv = process.env.NODE_ENV) {
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (isLocalTestHost(hostname)) {
    if (nodeEnv === "production") throw new Error("SITE_HOST_NOT_PUBLIC");
    return;
  }

  const address = hostname.replace(/^\[|\]$/g, "");
  if (isIP(address)) {
    if (!isPublicIp(address)) throw new Error("SITE_HOST_NOT_PUBLIC");
    return;
  }

  let addresses;
  try {
    addresses = await lookupImpl(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error("SITE_DNS_FAILED");
  }
  if (!addresses.length || addresses.some(({ address: resolvedAddress }) => !isPublicIp(resolvedAddress))) {
    throw new Error("SITE_HOST_NOT_PUBLIC");
  }
}

function decodeHtml(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|#39|lt|gt|nbsp);/gi, (entity, code) => {
    const normalized = code.toLowerCase();
    if (normalized === "amp") return "&";
    if (normalized === "quot") return '"';
    if (normalized === "apos" || normalized === "#39") return "'";
    if (normalized === "lt") return "<";
    if (normalized === "gt") return ">";
    if (normalized === "nbsp") return " ";
    const numeric = normalized.startsWith("#x")
      ? Number.parseInt(normalized.slice(2), 16)
      : Number.parseInt(normalized.slice(1), 10);
    return Number.isSafeInteger(numeric) && numeric >= 0 && numeric <= 0x10ffff
      ? String.fromCodePoint(numeric)
      : entity;
  });
}

function textFromHtml(value) {
  return decodeHtml(value
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim());
}

function getAttribute(attributes, name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = attributes.match(new RegExp(`\\b${escapedName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? "";
}

const NON_POST_PATHS = [
  /^\/page\/\d+(?:\/|$)/i,
  /^\/(?:category|tag|author|feed|search|wp-)(?:\/|$)/i,
];
const NON_PAGE_EXTENSIONS = /\.(?:css|js|json|xml|png|jpe?g|gif|webp|svg|ico|zip|rar|7z|mp4|mkv|avi|webm)$/i;

export function extractSiteUpdates(html, siteUrl, limit = 50) {
  const origin = new URL(siteUrl);
  const updates = [];
  const seen = new Set();
  const anchorPattern = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  let match;

  while ((match = anchorPattern.exec(String(html))) && updates.length < limit) {
    const href = decodeHtml(getAttribute(match[1], "href")).trim();
    if (!href) continue;

    let url;
    try {
      url = new URL(href, origin);
    } catch {
      continue;
    }
    if (url.origin !== origin.origin || url.username || url.password || url.search) {
      continue;
    }
    url.hash = "";
    if (url.pathname === "/" || NON_POST_PATHS.some((pattern) => pattern.test(url.pathname)) ||
        NON_PAGE_EXTENSIONS.test(url.pathname)) {
      continue;
    }

    const title = textFromHtml(getAttribute(match[1], "title") || match[2]).slice(0, 180);
    if (title.length < 4 || seen.has(url.toString())) continue;
    seen.add(url.toString());
    updates.push({ title, url: url.toString() });
  }

  return updates;
}

async function readLimitedBody(response) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_INDEX_BYTES) {
        await reader.cancel();
        throw new Error("SITE_PAGE_TOO_LARGE");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

export async function fetchSiteUpdates(siteUrl, fetchImpl = fetch, lookupImpl = dnsLookup) {
  const initialUrl = new URL(siteUrl);
  let currentUrl = initialUrl;
  const visited = new Set();

  for (let redirects = 0; redirects <= 3; redirects++) {
    if (visited.has(currentUrl.toString())) throw new Error("SITE_REDIRECT_LOOP");
    visited.add(currentUrl.toString());
    await assertPublicSiteDestination(currentUrl, lookupImpl);
    const response = await fetchImpl(currentUrl, {
      redirect: "manual",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,*/*",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(10_000),
    });

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location || redirects === 3) throw new Error("SITE_REDIRECT_LIMIT");
      const redirectedUrl = new URL(location, currentUrl);
      if (!["http:", "https:"].includes(redirectedUrl.protocol) ||
          redirectedUrl.username || redirectedUrl.password) {
        throw new Error("SITE_REDIRECT_HOST_CHANGED");
      }
      if (initialUrl.protocol === "https:" && redirectedUrl.protocol !== "https:") {
        throw new Error("SITE_REDIRECT_DOWNGRADE");
      }
      await response.body?.cancel();
      currentUrl = redirectedUrl;
      continue;
    }

    if (!response.ok) throw new Error(`SITE_HTTP_${response.status}`);
    const contentType = response.headers.get("content-type") || "";
    if (contentType && !/text\/html|application\/xhtml\+xml/i.test(contentType)) {
      throw new Error("SITE_NOT_HTML");
    }
    return extractSiteUpdates(await readLimitedBody(response), currentUrl);
  }

  throw new Error("SITE_REDIRECT_LIMIT");
}

function postKey(watcherId, postUrl) {
  return createHash("sha256").update(`${watcherId}\0${postUrl}`).digest("hex");
}

function safeFailureCode(error) {
  const message = error instanceof Error ? error.message : "";
  return /^SITE_(?:HTTP_\d{3}|REDIRECT_LIMIT|REDIRECT_LOOP|REDIRECT_DOWNGRADE|REDIRECT_HOST_CHANGED|NOT_HTML|PAGE_TOO_LARGE|DNS_FAILED|HOST_NOT_PUBLIC)$/.test(message)
    ? message
    : "SITE_FETCH_FAILED";
}

function retryDelay(intervalMs, attempts) {
  return Math.min(MAX_RETRY_BACKOFF_MS, intervalMs * (2 ** Math.max(0, attempts - 1)));
}

export async function pollSiteWatcher(watcher, {
  repository,
  fetchUpdates,
  onNewPost,
  now = new Date(),
  maxPostsPerPoll = MAX_POSTS_PER_POLL,
}) {
  const intervalMs = Number(watcher.intervalMinutes) * 60_000;
  const nextPollAt = new Date(now.getTime() + intervalMs);
  await repository.updateWatcher(watcher._id, {
    siteUrl: watcher.siteUrl,
    nextPollAt,
    lastError: null,
  });

  let updates;
  try {
    updates = await fetchUpdates(watcher.siteUrl);
  } catch (error) {
    const code = safeFailureCode(error);
    await repository.updateWatcher(watcher._id, { lastError: code });
    return { status: "failed", error: code, imported: 0 };
  }

  if (!watcher.initialized) {
    for (const update of updates) {
      await repository.markSeen(watcher._id, update.url);
    }
    await repository.updateWatcher(watcher._id, {
      initialized: true,
      lastCheckedAt: now,
      lastError: null,
    });
    return { status: "initialized", imported: 0, baselineCount: updates.length };
  }

  const unseen = [];
  for (const update of updates) {
    const state = await repository.getPostState(watcher._id, update.url);
    if (state?.status === "done") continue;
    if (state?.nextAttemptAt && new Date(state.nextAttemptAt) > now) continue;
    unseen.push({ ...update, attempts: Number(state?.attempts) || 0 });
  }

  let imported = 0;
  let failed = false;
  for (const update of unseen.reverse().slice(0, maxPostsPerPoll)) {
    try {
      await onNewPost(update);
      await repository.markSeen(watcher._id, update.url);
      imported++;
    } catch {
      failed = true;
      await repository.markFailed(watcher._id, update.url, update.attempts + 1, new Date(
        now.getTime() + retryDelay(intervalMs, update.attempts + 1),
      ));
    }
  }

  await repository.updateWatcher(watcher._id, {
    lastCheckedAt: now,
    lastError: failed ? "SITE_IMPORT_FAILED" : null,
  });
  return { status: failed ? "partial" : "checked", imported, pending: unseen.length - imported };
}

async function siteWatchCollections() {
  const db = await getMongoDb();
  const watchers = db.collection("siteWatchers");
  const seenPosts = db.collection("siteWatchSeenPosts");
  if (indexedDb !== db) {
    if (!indexPromise) {
      indexPromise = Promise.all([
        watchers.createIndex({ active: 1, nextPollAt: 1 }, { name: "site_watchers_due" }),
        seenPosts.createIndex({ watcherId: 1, seenAt: -1 }, { name: "site_watch_seen_recent" }),
      ]).then(() => {
        indexedDb = db;
      }).finally(() => {
        indexPromise = null;
      });
    }
    await indexPromise;
  }
  return { watchers, seenPosts };
}

let indexedDb;
let indexPromise;

export async function addSiteWatcher(rawUrl, intervalMinutes = DEFAULT_INTERVAL_MINUTES) {
  const siteUrl = normalizeSiteWatchUrl(rawUrl);
  const interval = Number(intervalMinutes);
  if (!Number.isInteger(interval) || interval < MIN_INTERVAL_MINUTES || interval > MAX_INTERVAL_MINUTES) {
    throw new Error(`Interval must be between ${MIN_INTERVAL_MINUTES} and ${MAX_INTERVAL_MINUTES} minutes.`);
  }

  const { watchers } = await siteWatchCollections();
  const now = new Date();
  const result = await watchers.updateOne(
    { _id: siteUrl },
    {
      $set: {
        siteUrl,
        intervalMinutes: interval,
        active: true,
        updatedAt: now,
        nextPollAt: now,
        lastError: null,
      },
      $setOnInsert: { addedAt: now, initialized: false },
    },
    { upsert: true },
  );
  return { siteUrl, created: result.upsertedCount === 1 };
}

export async function listSiteWatchers() {
  const { watchers } = await siteWatchCollections();
  const records = await watchers.find({}).sort({ addedAt: -1 }).toArray();
  return records.map((watcher) => ({ ...watcher, siteUrl: getSiteWatcherUrl(watcher) }));
}

export async function removeSiteWatcher(rawUrl) {
  const siteUrl = normalizeSiteWatchUrl(rawUrl);
  const { watchers, seenPosts } = await siteWatchCollections();
  const result = await watchers.deleteOne({ _id: siteUrl });
  if (result.deletedCount) await seenPosts.deleteMany({ watcherId: siteUrl });
  return result.deletedCount === 1;
}

export async function setSiteWatcherActive(rawUrl, active) {
  const siteUrl = normalizeSiteWatchUrl(rawUrl);
  const { watchers } = await siteWatchCollections();
  const result = await watchers.updateOne(
    { _id: siteUrl },
    { $set: { active: Boolean(active), nextPollAt: new Date(), updatedAt: new Date() } },
  );
  return result.matchedCount === 1;
}

export async function runSiteWatcherCycle(onNewPost, now = new Date()) {
  const { watchers, seenPosts } = await siteWatchCollections();
  const dueWatchers = await watchers.find({
    active: true,
    $or: [
      { siteUrl: { $exists: false } },
      { siteUrl: null },
      { siteUrl: "" },
      { nextPollAt: { $exists: false } },
      { nextPollAt: { $lte: now } },
    ],
  }).toArray();

  const results = [];
  for (const watcher of dueWatchers) {
    watcher.siteUrl = getSiteWatcherUrl(watcher);
    try {
      normalizeSiteWatchUrl(watcher.siteUrl);
    } catch {
      const intervalMs = Number(watcher.intervalMinutes) * 60_000;
      await watchers.updateOne(
        { _id: watcher._id },
        { $set: { nextPollAt: new Date(now.getTime() + intervalMs), lastError: "SITE_HOST_NOT_ALLOWED" } },
      );
      results.push({ siteUrl: watcher.siteUrl, status: "failed", error: "SITE_HOST_NOT_ALLOWED", imported: 0 });
      continue;
    }
    const repository = {
      getPostState: async (watcherId, postUrl) =>
        seenPosts.findOne({ _id: postKey(watcherId, postUrl) }),
      markSeen: async (watcherId, postUrl) => {
        await seenPosts.updateOne(
          { _id: postKey(watcherId, postUrl) },
          {
            $set: { watcherId, postUrl, seenAt: now, status: "done" },
            $unset: { attempts: "", nextAttemptAt: "" },
          },
          { upsert: true },
        );
      },
      markFailed: async (watcherId, postUrl, attempts, nextAttemptAt) => {
        await seenPosts.updateOne(
          { _id: postKey(watcherId, postUrl) },
          { $set: { watcherId, postUrl, status: "retry", attempts, nextAttemptAt } },
          { upsert: true },
        );
      },
      updateWatcher: async (watcherId, changes) => {
        await watchers.updateOne({ _id: watcherId }, { $set: changes });
      },
    };
    const result = await pollSiteWatcher(watcher, {
      repository,
      fetchUpdates: fetchSiteUpdates,
      onNewPost,
      now,
    });
    results.push({ siteUrl: watcher.siteUrl, ...result });
    const excessPosts = await seenPosts.find({ watcherId: watcher._id })
      .sort({ seenAt: -1 })
      .skip(5000)
      .project({ _id: 1 })
      .toArray();
    if (excessPosts.length) {
      await seenPosts.deleteMany({ _id: { $in: excessPosts.map((post) => post._id) } });
    }
  }
  return results;
}

export function startSiteWatcherLoop(onNewPost) {
  if (!process.env.MONGO_URI) return () => {};

  let stopped = false;
  let running = false;
  let timer;

  const tick = async () => {
    if (stopped) return;
    if (!running) {
      running = true;
      try {
        const results = await runSiteWatcherCycle(onNewPost);
        for (const result of results) {
          if (result.status === "failed" || result.status === "partial") {
            console.warn(`[site watcher] ${new URL(result.siteUrl).hostname}: ${result.error || "SITE_IMPORT_FAILED"}`);
          }
        }
      } catch (error) {
        console.warn("[site watcher] cycle failed:", error instanceof Error ? error.name : "UnknownError");
      } finally {
        running = false;
      }
    }
    if (!stopped) {
      timer = setTimeout(tick, POLL_LOOP_INTERVAL_MS);
      timer.unref?.();
    }
  };

  void tick();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
