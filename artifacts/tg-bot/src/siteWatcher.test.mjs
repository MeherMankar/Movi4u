import assert from "node:assert/strict";
import test from "node:test";
import {
  extractSiteUpdates,
  fetchSiteUpdates,
  getSiteWatcherUrl,
  normalizeSiteWatchUrl,
  pollSiteWatcher,
} from "./siteWatcher.mjs";

test("owner can add ordinary HTTPS sites without a host-list configuration", () => {
  assert.equal(
    normalizeSiteWatchUrl("https://updates.example.com/news", { nodeEnv: "production" }),
    "https://updates.example.com/news/",
  );
  assert.throws(
    () => normalizeSiteWatchUrl("http://updates.example.com/news", { nodeEnv: "production" }),
    /HTTPS/,
  );
  assert.equal(
    normalizeSiteWatchUrl("http://updates.local.test/news", { nodeEnv: "development" }),
    "http://updates.local.test/news/",
  );
  assert.throws(
    () => normalizeSiteWatchUrl("https://192.168.1.5/news", { nodeEnv: "production" }),
    /Private or reserved/,
  );
  assert.throws(
    () => normalizeSiteWatchUrl("https://updates.example.test/news", { nodeEnv: "production" }),
    /Local and reserved/,
  );
  assert.throws(
    () => normalizeSiteWatchUrl("https://updates.example.com/news?token=secret", {
      nodeEnv: "production",
    }),
    /query parameters/,
  );
});

test("existing watcher records recover their site URL from the MongoDB ID", () => {
  assert.equal(
    getSiteWatcherUrl({ _id: "https://updates.example.com/" }),
    "https://updates.example.com/",
  );
  assert.equal(
    getSiteWatcherUrl({ _id: "https://old.example.com/", siteUrl: "https://new.example.com/" }),
    "https://new.example.com/",
  );
});

test("site watcher extracts unique same-site post links and drops navigation and assets", () => {
  const updates = extractSiteUpdates(`
    <a href="/">Home</a>
    <a href="/page/2/">Next page</a>
    <a href="/category/new/">Category archive</a>
    <a href="/assets/poster.jpg">Poster download</a>
    <a href="/posts/hello-world/">Hello &amp; welcome</a>
    <a href="https://elsewhere.test/posts/nope">External post</a>
    <a href="/posts/with-query/?token=secret">Query-bearing post</a>
    <a href="/posts/hello-world/">Duplicate</a>
  `, "https://updates.example.test/");

  assert.deepEqual(updates, [{
    title: "Hello & welcome",
    url: "https://updates.example.test/posts/hello-world/",
  }]);
});

test("site watcher follows public HTTPS redirects and parses the final site's links", async () => {
  const updates = await fetchSiteUpdates(
    "https://updates.example.com/",
    async () => new Response('<a href="/new-post/">New post</a>', {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    async () => [{ address: "8.8.8.8", family: 4 }],
  );
  assert.deepEqual(updates, [{
    title: "New post",
    url: "https://updates.example.com/new-post/",
  }]);

  const requestedHosts = [];
  const redirectedUpdates = await fetchSiteUpdates(
    "https://updates.example.com/",
    async (url) => {
      requestedHosts.push(new URL(url).hostname);
      if (requestedHosts.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://canonical.example.net/releases/" },
        });
      }
      return new Response('<a href="/new-release/">New release</a>', {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    },
    async () => [{ address: "8.8.8.8", family: 4 }],
  );
  assert.deepEqual(requestedHosts, ["updates.example.com", "canonical.example.net"]);
  assert.deepEqual(redirectedUpdates, [{
    title: "New release",
    url: "https://canonical.example.net/new-release/",
  }]);

  await assert.rejects(
    fetchSiteUpdates(
      "https://updates.example.com/",
      async () => new Response(null, {
        status: 302,
        headers: { location: "http://updates.example.com/" },
      }),
      async () => [{ address: "8.8.8.8", family: 4 }],
    ),
    /SITE_REDIRECT_DOWNGRADE/,
  );

  await assert.rejects(
    fetchSiteUpdates(
      "https://updates.example.com/",
      async () => assert.fail("private destinations must be rejected before fetching"),
      async () => [{ address: "10.0.0.8", family: 4 }],
    ),
    /SITE_HOST_NOT_PUBLIC/,
  );

  await assert.rejects(
    fetchSiteUpdates(
      "https://updates.example.com/",
      async () => new Response("Forbidden", { status: 403 }),
      async () => [{ address: "8.8.8.8", family: 4 }],
    ),
    /SITE_HTTP_403/,
  );
});

test("watcher baselines existing posts and imports each newly seen post once", async () => {
  const seen = new Set();
  const states = new Map();
  const imported = [];
  const changes = [];
  const repository = {
    getPostState: async (_watcherId, postUrl) =>
      states.get(postUrl) || (seen.has(postUrl) ? { status: "done" } : null),
    markSeen: async (_watcherId, postUrl) => {
      seen.add(postUrl);
      states.set(postUrl, { status: "done" });
    },
    markFailed: async (_watcherId, postUrl, attempts, nextAttemptAt) =>
      states.set(postUrl, { status: "retry", attempts, nextAttemptAt }),
    updateWatcher: async (_watcherId, update) => changes.push(update),
  };
  const watcher = {
    _id: "https://updates.example.test/",
    siteUrl: "https://updates.example.test/",
    intervalMinutes: 10,
    initialized: false,
  };
  let updates = [{ title: "Existing post", url: "https://updates.example.test/old/" }];
  const fetchUpdates = async () => updates;
  const onNewPost = async (update) => imported.push(update.url);

  const baseline = await pollSiteWatcher(watcher, { repository, fetchUpdates, onNewPost });
  assert.equal(baseline.status, "initialized");
  assert.deepEqual(imported, []);

  updates = [
    { title: "Newer post", url: "https://updates.example.test/newer/" },
    { title: "Existing post", url: "https://updates.example.test/old/" },
  ];
  watcher.initialized = true;
  const firstPoll = await pollSiteWatcher(watcher, { repository, fetchUpdates, onNewPost });
  const secondPoll = await pollSiteWatcher(watcher, { repository, fetchUpdates, onNewPost });

  assert.equal(firstPoll.imported, 1);
  assert.equal(secondPoll.imported, 0);
  assert.deepEqual(imported, ["https://updates.example.test/newer/"]);
  assert.equal(changes.at(-1).lastError, null);
});

test("failed site imports back off and remain retryable without blocking newer posts", async () => {
  const states = new Map();
  const attempts = [];
  const repository = {
    getPostState: async (_watcherId, postUrl) => states.get(postUrl) || null,
    markSeen: async (_watcherId, postUrl) => states.set(postUrl, { status: "done" }),
    markFailed: async (_watcherId, postUrl, count, nextAttemptAt) =>
      states.set(postUrl, { status: "retry", attempts: count, nextAttemptAt }),
    updateWatcher: async () => {},
  };
  const watcher = {
    _id: "https://updates.example.test/",
    siteUrl: "https://updates.example.test/",
    intervalMinutes: 1,
    initialized: true,
  };
  const updates = [
    { title: "Newer working post", url: "https://updates.example.test/works/" },
    { title: "Older failing post", url: "https://updates.example.test/fails/" },
  ];
  const now = new Date("2026-01-01T00:00:00Z");
  const onNewPost = async (update) => {
    attempts.push(update.url);
    if (update.url.endsWith("/fails/")) throw new Error("temporary failure");
  };
  const options = { repository, fetchUpdates: async () => updates, onNewPost, now };

  const first = await pollSiteWatcher(watcher, options);
  const second = await pollSiteWatcher(watcher, options);

  assert.equal(first.status, "partial");
  assert.equal(second.status, "checked");
  assert.equal(second.imported, 0);
  assert.deepEqual(attempts, [
    "https://updates.example.test/fails/",
    "https://updates.example.test/works/",
  ]);
  assert.equal(states.get("https://updates.example.test/fails/").attempts, 1);
});
