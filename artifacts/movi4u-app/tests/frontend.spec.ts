import { test, expect } from "@playwright/test";

test("catalog and movie detail route render with mocked API", async ({ page }) => {
  test.setTimeout(60000);
  await page.route("**/api/indexed-media*", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        results: [{ id: "media-550", tmdbId: 550, mediaType: "movie", title: "Fight Club", releaseYear: 1999, overview: "Test overview", sourceCount: 1 }],
        page: 1,
        totalPages: 1,
        totalResults: 1,
      }),
    });
  });
  await page.route("**/api/catalog/genres*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ genres: [{ id: 18, name: "Drama" }] }),
  }));
  await page.route("**/api/movie-detail/550", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      id: 550,
      title: "Fight Club",
      originalTitle: "Fight Club",
      posterPath: null,
      backdropPath: null,
      releaseDate: "1999-10-15",
      runtime: 139,
      rating: 8.4,
      genres: ["Drama"],
      language: "en",
      overview: "Test overview",
      productionCountries: ["United States"],
    }),
  }));
  await page.route("**/api/media/by-tmdb/550/movie", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ media: { id: "media-1" }, sources: [] }),
  }));
  await page.route("**/api/watchlist/550", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ item: null }),
  }));
  await page.route("**/api/auth/me", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ user: null }),
  }));

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/");
  await expect(page.getByText("Fight Club").first()).toBeVisible();

  await page.getByRole("button", { name: "Switch to light theme" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  await page.evaluate(() => {
    window.history.pushState({}, "", "/movie/550");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page.getByRole("heading", { name: "Fight Club" })).toBeVisible();
  await expect(page.getByRole("button", { name: "No authorized source" })).toBeDisabled();
});

test("catalog cards open the player instead of details", async ({ page }) => {
  await page.route("**/api/indexed-media*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      results: [{ id: "media-550", tmdbId: 550, mediaType: "movie", title: "Fight Club", releaseYear: 1999, overview: "Test overview", sourceCount: 1 }],
      page: 1,
      totalPages: 1,
      totalResults: 1,
    }),
  }));
  await page.route("**/api/auth/me", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ user: null }),
  }));
  await page.goto("/");
  await page.locator(".m4u-card-play-fab").click({ force: true });
  await expect(page).toHaveURL(/type=movie&title=Fight(?:\+|%20)Club&id=550/);
});

test("catalog pages use five complete seven-card rows", async ({ page }) => {
  await page.route("**/api/indexed-media*", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        results: Array.from({ length: 35 }, (_, index) => ({
          id: `media-${index + 1}`,
          tmdbId: null,
          mediaType: "movie",
          title: `Catalog title ${index + 1}`,
          releaseYear: 2026,
          overview: "",
          sourceCount: 1,
        })),
        page: 1,
        totalPages: 5,
        totalResults: 175,
      }),
    });
  });
  await page.route("**/api/catalog/genres*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ genres: [] }),
  }));
  await page.route("**/api/auth/me", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ user: null }),
  }));

  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/");

  const grid = page.locator('[aria-label="Indexed media catalog"]');
  const cards = grid.locator(".m4u-card");
  await expect(cards).toHaveCount(35);
  await expect(page.getByText("Page 1 of 5")).toBeVisible();

  const layout = await grid.evaluate((element) => {
    const gridRect = element.getBoundingClientRect();
    const cards = Array.from(element.querySelectorAll(".m4u-card"), (card) => {
      const rect = card.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width };
    });
    const rows = new Map<number, typeof cards>();
    for (const card of cards) {
      const rowKey = Math.round(card.y);
      const nearKey = [...rows.keys()].find((key) => Math.abs(key - rowKey) < 2);
      const key = nearKey ?? rowKey;
      rows.set(key, [...(rows.get(key) || []), card]);
    }
    const rowCounts = [...rows.values()].map((row) => row.length);
    const lastRow = [...rows.values()].at(-1) || [];
    const lastRowCenter = lastRow.length
      ? (lastRow[0].x + lastRow[lastRow.length - 1].x + lastRow[lastRow.length - 1].width) / 2
      : 0;
    return { rowCounts, lastRowCenter, gridCenter: gridRect.x + gridRect.width / 2 };
  });

  expect(layout.rowCounts).toEqual([7, 7, 7, 7, 7]);
  expect(Math.abs(layout.lastRowCenter - layout.gridCenter)).toBeLessThan(2);
});

test("franchise search starts one live search without per-title duplicate jobs", async ({ page }) => {
  let liveSearchRequests = 0;
  let onDemandRequests = 0;
  await page.route("**/api/auth/me", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ user: null }),
  }));
  await page.route("**/api/indexed-media*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      results: [{ id: "batman-2022", tmdbId: 414906, mediaType: "movie", title: "The Batman", releaseYear: 2022, overview: "", sourceCount: 1 }],
      page: 1,
      totalPages: 1,
      totalResults: 1,
    }),
  }));
  await page.route("**/api/catalog?*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      results: [
        { id: 1, title: "Batman", releaseDate: "1989-06-23", posterPath: null },
        { id: 2, title: "Batman Begins", releaseDate: "2005-06-15", posterPath: null },
        { id: 3, title: "The Batman", releaseDate: "2022-03-04", posterPath: null },
      ],
    }),
  }));
  await page.route(/\/api\/fzsearch\?/, (route) => {
    liveSearchRequests++;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ status: "searching" }),
    });
  });
  await page.route(/\/api\/fzsearch\/status\?/, (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ status: "done" }),
  }));
  await page.route("**/api/on-demand?*", (route) => {
    onDemandRequests++;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ status: "searching", jobId: "test-job" }),
    });
  });

  await page.goto("/?query=Batman");
  await expect(page.getByRole("heading", { name: 'Results for "Batman"' })).toBeVisible({ timeout: 2000 });
  await expect.poll(() => liveSearchRequests).toBe(1);
  await expect(page.getByText('"Batman" has been added to the catalog.')).toBeVisible();
  expect(onDemandRequests).toBe(0);
});

test("search only shows released TMDB matches when no titles are indexed yet", async ({ page }) => {
  await page.route("**/api/auth/me", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ user: null }),
  }));
  await page.route("**/api/indexed-media*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ results: [], page: 1, totalPages: 1, totalResults: 0 }),
  }));
  await page.route("**/api/catalog?*", async (route) => {
    const type = new URL(route.request().url()).searchParams.get("type");
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        results: type === "movie"
          ? [
              { id: 123, title: "Hridayam", releaseDate: "2022-01-21", posterPath: "/hridayam.jpg" },
              { id: 124, title: "Upcoming Hridayam", releaseDate: "2999-01-01", posterPath: "/upcoming.jpg" },
            ]
          : [],
      }),
    });
  });
  await page.route(/\/api\/fzsearch\?/, (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ status: "searching" }),
  }));
  await page.route(/\/api\/fzsearch\/status\?/, (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ status: "done" }),
  }));

  await page.goto("/?query=Hridayam");
  await expect(page.locator(".m4u-card--unindexed")).toHaveCount(1);
  await expect(page.getByText("Upcoming Hridayam")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Find sources" })).toBeVisible();
  await expect(page.getByText(/isn't available/)).toHaveCount(0);
});

test("on-demand search stops showing Searching when its job completes", async ({ page }) => {
  let onDemandComplete = false;
  let statusPolls = 0;
  await page.route("**/api/auth/me", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ user: null }),
  }));
  await page.route("**/api/movie-detail/**", (route) => route.fulfill({
    status: 404,
    contentType: "application/json",
    body: JSON.stringify({ error: "No indexed movie details." }),
  }));
  await page.route("**/api/indexed-media*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify(onDemandComplete
      ? {
          results: [{ id: "hridayam-2022", tmdbId: 123, mediaType: "movie", title: "Hridayam", releaseYear: 2022, overview: "", sourceCount: 1 }],
          page: 1,
          totalPages: 1,
          totalResults: 1,
        }
      : { results: [], page: 1, totalPages: 1, totalResults: 0 }),
  }));
  await page.route("**/api/catalog?*", (route) => {
    const type = new URL(route.request().url()).searchParams.get("type");
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        results: type === "movie"
          ? [{ id: 123, title: "Hridayam", releaseDate: "2022-01-21", posterPath: null }]
          : [],
      }),
    });
  });
  await page.route(/\/api\/fzsearch\?/, (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ status: "searching" }),
  }));
  await page.route(/\/api\/fzsearch\/status\?/, (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ status: "done" }),
  }));
  await page.route("**/api/on-demand?*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ status: "searching", jobId: "hridayam-job" }),
  }));
  await page.route("**/api/on-demand/status?*", (route) => {
    statusPolls++;
    if (statusPolls === 1) {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ status: "searching" }),
      });
    }
    onDemandComplete = true;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ status: "found", sourceCount: 1 }),
    });
  });

  await page.goto("/?query=Hridayam");
  await page.getByRole("button", { name: "Find sources" }).click();
  await expect(page.getByRole("button", { name: "Searching…" })).toBeVisible();
  await expect(page.locator(".m4u-card--unindexed")).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator(".m4u-grid .m4u-card").filter({ hasText: "Hridayam" })).toBeVisible();
  expect(statusPolls).toBeGreaterThanOrEqual(2);
});

test("Telegram source deep links open their original Telegram post", async ({ page }) => {
  await page.route("https://t.me/c/1234567890/42", (route) => route.fulfill({
    contentType: "text/html",
    body: "Telegram post",
  }));
  await page.goto("/?source=telegram%3Achannel%3A-1001234567890%3A42");
  await expect(page).toHaveURL("https://t.me/c/1234567890/42");
});

test("Download on a Telegram bot source opens the bot", async ({ page }) => {
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ error: "Authentication required." }),
  }));
  await page.route("**/api/media/by-tmdb/453395/movie", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      media: { id: "media-453395" },
      sources: [{
        id: "source-bot",
        provider: "direct",
        sourceType: "direct_https",
        supportsStreaming: false,
        telegramUrl: "https://t.me/MoviBot?start=file-123",
      }],
    }),
  }));
  await page.route("**/api/movie-detail/453395", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ id: 453395, title: "Test Movie", posterPath: null, backdropPath: null }),
  }));
  await page.route("https://t.me/**", (route) => route.fulfill({
    contentType: "text/html",
    body: "Telegram bot",
  }));

  await page.goto("/?type=movie&id=453395&title=Test%20Movie");
  const openTelegram = page.getByRole("button", { name: "Open in Telegram" });
  await expect(openTelegram).toBeVisible();
  await openTelegram.click();
  await expect(page).toHaveURL("https://t.me/MoviBot?start=file-123");
});

test("catalog filters apply quality, language, year, season, episode and tags", async ({ page }) => {
  const requests: string[] = [];
  await page.route("**/api/indexed-media*", async (route) => {
    requests.push(route.request().url());
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ results: [], page: 1, totalPages: 1, totalResults: 0 }),
    });
  });
  await page.route("**/api/auth/me", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ user: null }),
  }));
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/");

  await page.getByLabel("Quality").selectOption("1080p");
  await page.getByLabel("Language").fill("HINDI");
  await page.getByLabel("Year").fill("2026");
  await page.getByLabel("Season").fill("2");
  await page.getByLabel("Episode").fill("4");
  await page.getByLabel("Tag or codec").fill("x265");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect.poll(() => requests.some((request) => {
    const params = new URL(request).searchParams;
    return params.get("quality") === "1080p" &&
      params.get("language") === "hindi" &&
    params.get("year") === "2026" &&
    params.get("season") === "2" &&
    params.get("episode") === "4" &&
    params.get("tag") === "x265";
  })).toBe(true);

  const requestCountBeforeClear = requests.length;
  await page.locator(".m4u-catalog-filters").getByRole("button", { name: "Clear filters" }).click();
  await expect.poll(() => requests.length).toBeGreaterThan(requestCountBeforeClear);
  const clearedParams = new URL(requests.at(-1)!).searchParams;
  expect(clearedParams.has("quality")).toBe(false);
  expect(clearedParams.has("language")).toBe(false);
  expect(clearedParams.has("year")).toBe(false);
  expect(clearedParams.has("season")).toBe(false);
  expect(clearedParams.has("episode")).toBe(false);
  expect(clearedParams.has("tag")).toBe(false);
});

test("tv detail and season episodes render cleanly", async ({ page }) => {
  await page.route("**/api/auth/me", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ user: null }),
  }));
  await page.route("**/api/tv-detail/1399", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      id: 1399,
      title: "Game of Thrones",
      originalTitle: "Game of Thrones",
      posterPath: null,
      backdropPath: null,
      firstAirDate: "2011-04-17",
      rating: 8.4,
      genres: ["Drama", "Fantasy"],
      language: "en",
      overview: "Nine noble families fight for control over Westeros.",
      numberOfSeasons: 1,
      seasons: [{ seasonNumber: 1, name: "Season 1", episodeCount: 10, posterPath: null }],
    }),
  }));
  await page.route("**/api/watchlist/1399", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ item: null }),
  }));
  await page.route("**/api/season-episodes*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      episodes: [{
        episode_number: 1,
        name: "Winter Is Coming",
        overview: "Lord Eddard Stark is asked to serve as Hand of the King.",
        still_path: null,
        runtime: 62,
        air_date: "2011-04-17",
      }],
    }),
  }));

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/tv/1399");
  await expect(page.getByRole("heading", { name: "Game of Thrones" })).toBeVisible();
  await page.getByRole("link", { name: /Season 1/i }).first().click();
  await expect(page.getByText("Winter Is Coming")).toBeVisible();
});

test("episode panel ignores stale season responses", async ({ page }) => {
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ error: "Authentication required." }),
  }));
  const sources = [{
    id: "tv-source",
    provider: "telegram",
    sourceType: "telegram",
    supportsStreaming: true,
  }];
  await page.route("**/api/media/by-tmdb/1399/tv", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ media: { id: "tv-media" }, sources }),
  }));
  await page.route("**/api/media/tv-media/playback", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      playbackToken: "test-token",
      playbackType: "telegram",
      sourceId: "tv-source",
      streamUrl: "/api/telegram/stream/tv-source?token=test-token&mediaId=tv-media",
      mimeType: "video/mp4",
    }),
  }));
  await page.route("**/api/telegram/stream/**", (route) => route.fulfill({
    status: 200,
    contentType: "video/mp4",
    body: Buffer.from([0, 1, 2, 3]),
  }));
  await page.route("**/api/series-info?tmdbId=1399", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      seasons: [
        { season_number: 1, name: "Season 1", episode_count: 2 },
        { season_number: 2, name: "Season 2", episode_count: 2 },
      ],
    }),
  }));
  await page.route("**/api/season-episodes?*", async (route) => {
    const season = new URL(route.request().url()).searchParams.get("season");
    if (season === "1") await new Promise((resolve) => setTimeout(resolve, 300));
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        episodes: [{
          episode_number: 1,
          name: season === "1" ? "Old season response" : "Current season response",
          overview: "",
          still_path: null,
          runtime: 40,
          air_date: "2020-01-01",
        }],
      }),
    });
  });

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/?type=tv&id=1399&title=Game%20of%20Thrones");
  await page.getByRole("button", { name: "Episodes" }).click();
  await page.getByRole("button", { name: /Season 1/ }).click();
  await page.getByRole("button", { name: "Back to seasons" }).click();
  await page.getByRole("button", { name: /Season 2/ }).click();
  await expect(page.getByText("Current season response")).toBeVisible();
  await page.waitForTimeout(350);
  await expect(page.getByText("Old season response")).toHaveCount(0);
  await expect(page.getByText("Current season response")).toBeVisible();
});

test("library view renders cleanly", async ({ page }) => {
  await page.route("**/api/auth/me", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ user: null }),
  }));

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/?library=1");
  await expect(page.getByRole("heading", { name: "Your library" })).toBeVisible();
});

test("unauthenticated player can use a signed anonymous playback session", async ({ page }) => {
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ error: "Authentication required." }),
  }));
  await page.route("**/api/media/by-tmdb/453395/movie", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      media: { id: "media-453395" },
      sources: [{ id: "source-1", provider: "telegram", sourceType: "telegram", supportsStreaming: true }],
    }),
  }));
  await page.route("**/api/media/media-453395/playback", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      playbackToken: "test-token",
      playbackType: "telegram",
      mimeType: "video/mp4",
      metadata: { reference: "telegram:channel:-100123:42" },
    }),
  }));
  await page.route("**/api/telegram/stream/**", (route) => route.fulfill({
    status: 200,
    contentType: "video/mp4",
    body: Buffer.from([0, 1, 2, 3]),
  }));

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/?type=movie&id=453395&title=Doctor%20Strange");
  await expect(page.getByRole("heading", { name: "Sign in to play this title" })).toHaveCount(0);
});

test("managed browser torrents stream from the supplied magnet and stop cleanly", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      p2pDestroyCount: 0,
      p2pMagnet: "",
      WebTorrent: class {
        on() {}
        add(magnet: string, ready: (torrent: unknown) => void) {
          (window as Window & { p2pMagnet: string }).p2pMagnet = magnet;
          setTimeout(() => ready({
            files: [{
              name: "mock-video.mp4",
              length: 10,
              renderTo: (_video: HTMLVideoElement, done?: (error?: Error | null) => void) => done?.(null),
            }],
            progress: 0.5,
            downloadSpeed: 2048,
          }), 0);
        }
        destroy() {
          (window as Window & { p2pDestroyCount: number }).p2pDestroyCount += 1;
        }
      },
    });
  });
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ error: "Authentication required." }),
  }));
  await page.route("**/api/media/by-tmdb/453395/movie", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      media: { id: "media-453395" },
      sources: [{
        id: "torrent-453395",
        provider: "torrent",
        sourceType: "webtorrent",
        quality: "1080p",
        supportsStreaming: false,
        torrentMagnet: `magnet:?xt=urn:btih:${"a".repeat(40)}&tr=udp%3A%2F%2Ftracker.invalid%3A80&ws=http%3A%2F%2F127.0.0.1%2F`,
      }],
    }),
  }));

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/?type=movie&id=453395&title=Rights-cleared%20film");
  const p2pToggle = page.getByRole("button", { name: "Stream torrent in browser" });
  await expect(p2pToggle).toBeVisible();
  await p2pToggle.click();
  await expect(page.getByRole("button", { name: "Stop browser torrent" })).toHaveClass(/is-accent/);
  await expect(page.locator("video.cine-p2p-player")).toBeVisible();
  const browserMagnet = await page.evaluate(() => (window as Window & { p2pMagnet: string }).p2pMagnet);
  expect(browserMagnet).toContain("tracker.openwebtorrent.com");
  expect(browserMagnet).not.toContain("tracker.invalid");
  expect(browserMagnet).not.toContain("127.0.0.1");

  await page.getByRole("button", { name: "Stop browser torrent" }).click();
  await expect(page.locator("video.cine-p2p-player")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Stream torrent in browser" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as Window & { p2pDestroyCount: number }).p2pDestroyCount)).toBe(1);
  await p2pToggle.click();
  await expect(page.locator("video.cine-p2p-player")).toBeVisible();
  await page.locator("video.cine-p2p-player").evaluate((video) => {
    video.dispatchEvent(new Event("error"));
  });
  await expect(page.getByRole("button", { name: "Stream torrent in browser" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as Window & { p2pDestroyCount: number }).p2pDestroyCount)).toBe(2);
});

test("owner can add, hide, and publish managed browser torrents", async ({ page }) => {
  let torrent: Record<string, unknown> | null = null;
  await page.route("**/api/auth/me", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ user: { role: "owner" } }),
  }));
  await page.route("**/api/owner/dashboard", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ overview: {} }),
  }));
  await page.route("**/api/owner/users**", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ users: [], page: 1, totalPages: 1, total: 0 }),
  }));
  await page.route("**/api/owner/audit**", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ logs: [], page: 1, totalPages: 1, total: 0 }),
  }));
  await page.route("**/api/owner/playback-failures**", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ failures: [], summary: [], page: 1, totalPages: 1, total: 0 }),
  }));
  await page.route("**/api/owner/media?*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      media: [{ id: "media-1", title: "Rights-cleared film", mediaType: "movie", sourceCount: 0 }],
      page: 1,
      totalPages: 1,
      total: 1,
    }),
  }));
  await page.route("**/api/owner/media-sources**", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ sources: [], page: 1, totalPages: 1, total: 0 }),
  }));
  await page.route("**/api/owner/workers", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ workers: [] }),
  }));
  await page.route("**/api/owner/analytics", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({}),
  }));
  await page.route("**/api/media/media-1/torrent-sources", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ sources: torrent ? [torrent] : [] }),
  }));
  await page.route("**/api/media/media-1/sources", async (route) => {
    const body = route.request().postDataJSON();
    torrent = {
      id: "torrent-1",
      provider: body.provider,
      quality: body.quality,
      label: body.label,
      torrentMagnet: body.sourceReference,
      isActive: true,
    };
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ source: torrent }) });
  });
  await page.route("**/api/sources/torrent-1", async (route) => {
    if (route.request().method() === "PATCH" && torrent) {
      torrent = { ...torrent, ...route.request().postDataJSON() };
    }
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ source: torrent }) });
  });

  await page.goto("/owner");
  await page.getByRole("button", { name: "Manage torrents" }).click();
  await page.getByLabel("Magnet link").fill(`magnet:?xt=urn:btih:${"a".repeat(40)}`);
  await page.getByLabel("Quality").fill("720p");
  await page.getByLabel("Label").fill("Web seed");
  await page.getByRole("button", { name: "Add torrent" }).click();
  await expect(page.getByText("Web seed")).toBeVisible();
  await page.getByRole("button", { name: "Hide" }).click();
  await expect(page.getByText("hidden")).toBeVisible();
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("listed")).toBeVisible();
});

test("direct playback retries the same source through its authorized stream relay", async ({ page }) => {
  let playbackRequests = 0;
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ error: "Authentication required." }),
  }));
  await page.route("**/api/media/by-tmdb/453395/movie", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      media: { id: "media-453395" },
      sources: [{
        id: "source-1",
        provider: "direct",
        sourceType: "direct_https",
        quality: "720p",
        resolution: "720p",
        supportsStreaming: true,
      }],
    }),
  }));
  await page.route("**/api/media/media-453395/playback", async (route) => {
    playbackRequests += 1;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        playbackToken: "test-token",
        playbackType: "direct",
        provider: "direct",
        sourceId: "source-1",
        streamUrl: "/api/playback/media-453395/stream/source-1?token=test-token",
        directPlay: {
          url: "https://dummy-video.invalid/test.mp4",
          mimeType: "video/mp4",
          supportsRange: true,
        },
        mimeType: "video/mp4",
      }),
    });
  });
  await page.route("https://dummy-video.invalid/test.mp4", (route) => route.fulfill({
    status: 200,
    contentType: "video/mp4",
    body: Buffer.from([0, 1, 2, 3]),
  }));
  await page.route("**/api/playback/media-453395/stream/**", (route) => route.fulfill({
    status: 200,
    contentType: "video/mp4",
    body: Buffer.from([0, 1, 2, 3]),
  }));

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/?type=movie&id=453395&title=Test%20Video");

  const player = page.locator("movi-player.cine-media-player");
  if (!(await player.isVisible())) {
    await page.getByRole("button", { name: "Play source" }).click();
  }
  await expect(player).toBeVisible();
  await expect(player.locator(":scope > source")).toHaveAttribute("src", "https://dummy-video.invalid/test.mp4");
  await expect.poll(() => playbackRequests).toBeGreaterThan(0);
  const playbackRequestsBeforeFallback = playbackRequests;
  await player.evaluate((element) => {
    element.dataset.sourceReloadCount = "0";
    element.addEventListener("loadstart", () => {
      element.dataset.sourceReloadCount = String(Number(element.dataset.sourceReloadCount) + 1);
    });
  });
  await page.waitForTimeout(0);
  const reloadCountBeforeFallback = Number(await player.getAttribute("data-source-reload-count"));
  await player.locator(":scope > source").evaluate((source) => {
    source.setAttribute("data-initial-source-node", "true");
  });
  await player.evaluate((element) => {
    element.dispatchEvent(new CustomEvent("errordisplay", {
      bubbles: true,
      composed: true,
      detail: {
        title: "Access Expired",
        message: "The link is no longer valid.",
        canRetry: true,
        canTrySoftware: false,
      },
    }));
  });

  await expect(player.locator(":scope > source")).toHaveAttribute(
    "src",
    /\/api\/playback\/media-453395\/stream\/source-1\?token=test-token$/,
  );
  await expect(player.locator(":scope > source")).not.toHaveAttribute("data-initial-source-node", "true");
  await expect.poll(() => player.getAttribute("data-source-reload-count").then(Number)).toBeGreaterThan(
    reloadCountBeforeFallback,
  );
  expect(playbackRequests).toBe(playbackRequestsBeforeFallback);
});

test("player switches to another quality after its active source expires", async ({ page }) => {
  const authorizedSources: string[] = [];
  const sources = [
    { id: "source-480", provider: "direct", sourceType: "direct_https", quality: "480p", resolution: "480p", supportsStreaming: true },
    { id: "source-2160", provider: "direct", sourceType: "direct_https", quality: "2160p", resolution: "2160p", container: "mkv", originalFilename: "test-2160.mkv", supportsStreaming: true },
  ];
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ error: "Authentication required." }),
  }));
  await page.route("**/api/media/by-tmdb/453395/movie", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      media: { id: "media-453395" },
      sources,
    }),
  }));
  await page.route("**/api/media/media-453395/sources", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ media: { id: "media-453395" }, sources }),
  }));
  await page.route("**/api/media/media-453395/playback", async (route) => {
    const sourceId = route.request().postDataJSON().sourceId as string;
    authorizedSources.push(sourceId);
    const token = `token-${sourceId}-${authorizedSources.filter((id) => id === sourceId).length}`;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        playbackToken: token,
        playbackType: "direct",
        provider: "direct",
        sourceId,
        streamUrl: `/api/playback/media-453395/stream/${sourceId}?token=${token}`,
        mimeType: sourceId === "source-2160" ? "video/x-matroska" : "video/mp4",
      }),
    });
  });
  await page.route("**/api/playback/media-453395/stream/**", (route) => route.fulfill({
    status: 200,
    contentType: "video/mp4",
    body: Buffer.from([0, 1, 2, 3]),
  }));

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/?type=movie&id=453395&title=Test%20Video");

  const player = page.locator("movi-player.cine-media-player");
  if (!(await player.isVisible())) {
    await page.getByRole("button", { name: "Play source" }).click();
  }
  await expect(player).toBeVisible();
  const activeSource = player.locator(':scope > source[data-default]');
  await expect(activeSource).toHaveAttribute("src", /source-480/);

  const dispatchPlaybackError = () => player.evaluate((element) => {
    element.dispatchEvent(new CustomEvent("errordisplay", {
      bubbles: true,
      composed: true,
      detail: {
        title: "Access Expired",
        message: "The link is no longer valid.",
        canRetry: true,
        canTrySoftware: false,
      },
    }));
  });

  const preload2160Authorizations = authorizedSources.filter((id) => id === "source-2160").length;
  for (
    let attempt = 0;
    attempt < 3 && authorizedSources.filter((id) => id === "source-2160").length <= preload2160Authorizations;
    attempt += 1
  ) {
    const previous480pAttempts = authorizedSources.filter((id) => id === "source-480").length;
    await dispatchPlaybackError();
    await expect.poll(() =>
      authorizedSources.filter((id) => id === "source-2160").length > preload2160Authorizations ||
      authorizedSources.filter((id) => id === "source-480").length > previous480pAttempts
    ).toBe(true);
  }

  await expect.poll(() =>
    authorizedSources.filter((id) => id === "source-2160").length > preload2160Authorizations
  ).toBe(true);
  await expect(activeSource).toHaveAttribute("src", /source-2160/);
});

test("HLS playback selects an adaptive engine for segmented streams", async ({ page }) => {
  let vidlinkRequests = 0;
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ error: "Authentication required." }),
  }));
  await page.route("**/api/media/by-tmdb/550/movie", (route) => route.fulfill({
    status: 404,
    contentType: "application/json",
    body: JSON.stringify({ error: "No registered sources." }),
  }));
  await page.route("**/api/vidlink-stream?*", (route) => {
    vidlinkRequests += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ url: "/api/hls-proxy?url=https%3A%2F%2Fcdn.example%2Fmovie.m3u8" }),
    });
  });
  await page.route("**/api/hls-proxy?*", (route) => route.fulfill({
    contentType: "application/vnd.apple.mpegurl",
    body: "#EXTM3U\n#EXT-X-ENDLIST\n",
  }));

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/?type=movie&id=550&title=Segmented%20Movie");

  const player = page.locator("movi-player");
  await expect(player).toBeVisible();
  await expect(player).toHaveAttribute("engine", "shaka hlsjs native wasm");
  await expect(player.locator("source")).toHaveAttribute("type", "application/vnd.apple.mpegurl");
  await player.evaluate((element) => {
    element.dispatchEvent(new CustomEvent("errordisplay", {
      bubbles: true,
      detail: {
        title: "Network Error",
        message: "Could not load this source.",
        canRetry: true,
        canTrySoftware: false,
      },
    }));
  });
  await expect(page.locator(".cine-playback-error")).toBeVisible();
  await page.getByRole("button", { name: "Retry playback" }).click();
  await expect.poll(() => vidlinkRequests).toBe(2);
  await expect(page.locator(".cine-playback-error")).toHaveCount(0);
});

test("player resumes saved progress and preserves its current position after source fallback", async ({ page }) => {
  const requestedSources: string[] = [];
  await page.addInitScript(() => {
    Math.random = () => 0;
    localStorage.setItem("movi4u:library:v1", JSON.stringify([{
      key: "movie:453395",
      type: "movie",
      title: "Doctor Strange",
      poster: "",
      overview: "",
      year: "2016",
      tmdbId: "453395",
      imdbId: "",
      season: 1,
      episode: 1,
      liked: false,
      watchlisted: false,
      lastPlayedAt: Date.now(),
      position: 1200,
      duration: 7200,
    }]));

    const installPlayerState = () => {
      const player = document.querySelector("movi-player") as (HTMLElement & {
        currentTime: number;
        duration: number;
        readyState: number;
      }) | null;
      if (!player || player.dataset.resumeTestReady) return;
      player.dataset.resumeTestReady = "true";
      let currentTime = 0;
      Object.defineProperties(player, {
        currentTime: {
          configurable: true,
          get: () => currentTime,
          set: (value: number) => { currentTime = value; },
        },
        duration: { configurable: true, value: 7200 },
        readyState: { configurable: true, value: 1 },
      });
    };
    document.addEventListener("DOMContentLoaded", () => {
      new MutationObserver(installPlayerState).observe(document.documentElement, { childList: true, subtree: true });
    }, { once: true });
  });
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ error: "Authentication required." }),
  }));
  await page.route("**/api/media/by-tmdb/453395/movie", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      media: { id: "media-453395" },
      sources: [
        { id: "source-1", provider: "telegram", sourceType: "telegram", quality: "1080p", resolution: "1080p", container: "mp4", supportsStreaming: true },
        { id: "source-2", provider: "telegram", sourceType: "telegram", quality: "1080p", resolution: "1080p", container: "mp4", supportsStreaming: true },
        { id: "source-3", provider: "telegram", sourceType: "telegram", quality: "1080p", resolution: "1080p", container: "mp4", supportsStreaming: true },
      ],
    }),
  }));
  await page.route("**/api/media/media-453395/sources", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      media: { id: "media-453395" },
      sources: [
        { id: "source-1", provider: "telegram", sourceType: "telegram", quality: "1080p", resolution: "1080p", container: "mp4", supportsStreaming: true },
        { id: "source-2", provider: "telegram", sourceType: "telegram", quality: "1080p", resolution: "1080p", container: "mp4", supportsStreaming: true },
        { id: "source-3", provider: "telegram", sourceType: "telegram", quality: "1080p", resolution: "1080p", container: "mp4", supportsStreaming: true },
      ],
    }),
  }));
  await page.route("**/api/media/media-453395/playback", async (route) => {
    const sourceId = route.request().postDataJSON().sourceId as string;
    requestedSources.push(sourceId);
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        playbackToken: "test-token",
        playbackType: "telegram",
        sourceId,
        streamUrl: `/api/telegram/stream/${sourceId}?token=test-token&mediaId=media-453395`,
        mimeType: "video/mp4",
      }),
    });
  });
  await page.route("**/api/telegram/stream/**", (route) => route.fulfill({
    status: 200,
    contentType: "video/mp4",
    body: Buffer.from([0, 1, 2, 3]),
  }));

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/?type=movie&id=453395&title=Doctor%20Strange");
  const player = page.locator("movi-player.cine-media-player");
  await expect(player).toBeVisible();
  await player.evaluate((element) => {
    const root = element.shadowRoot;
    const list = root?.querySelector(".movi-audio-track-list");
    if (!list) return;
    list.innerHTML = `
      <div class="movi-audio-track-item" data-track-id="1">
        <span class="movi-audio-track-label">Telegram - @PrakyTV HIN</span>
        <span class="movi-audio-track-info">HIN • EAC3 5.1</span>
      </div>
      <div class="movi-audio-track-item" data-track-id="2">
        <span class="movi-audio-track-label">Telegram - @PrakyTV TAM</span>
        <span class="movi-audio-track-info">TAM • AAC Stereo</span>
      </div>`;
  });
  await expect.poll(() => player.evaluate((element) =>
    Array.from(element.shadowRoot?.querySelectorAll(".movi-audio-track-label") || []).map((item) => item.textContent),
  )).toEqual(["Hindi", "Tamil"]);
  await expect.poll(() => player.evaluate((element) =>
    Array.from(element.shadowRoot?.querySelectorAll(".movi-audio-track-info") || []).map((item) => item.textContent),
  )).toEqual(["EAC3 5.1", "AAC Stereo"]);
  await player.evaluate((element) => {
    const root = element.shadowRoot;
    const list = root?.querySelector(".movi-subtitle-track-list");
    if (!list) return;
    list.innerHTML = `
      <div class="movi-subtitle-track-item" data-track-id="11">
        <span class="movi-subtitle-track-label">Telegram - @PrakyTV HIN</span>
        <span class="movi-subtitle-track-info">HIN • Text</span>
      </div>
      <div class="movi-subtitle-track-item" data-subtitle-lang="tam">
        <span class="movi-subtitle-track-label">Telegram - @PrakyTV</span>
        <span class="movi-subtitle-track-info">TAM</span>
      </div>`;
  });
  await expect.poll(() => player.evaluate((element) =>
    Array.from(element.shadowRoot?.querySelectorAll(".movi-subtitle-track-label") || []).map((item) => item.textContent),
  )).toEqual(["Hindi", "Tamil"]);
  await player.evaluate((element) => {
    const root = element.shadowRoot;
    let resumeDialog = root?.querySelector(".movi-resume-dialog");
    if (!resumeDialog) {
      resumeDialog = document.createElement("div");
      resumeDialog.className = "movi-resume-dialog";
      resumeDialog.innerHTML = '<div class="movi-resume-text">Resume from <span class="movi-resume-time">35:11</span>?</div><div class="movi-resume-buttons"><button class="movi-resume-no">Cancel</button><button class="movi-resume-yes">Resume</button></div>';
      root?.appendChild(resumeDialog);
    } else {
      const cancel = resumeDialog.querySelector(".movi-resume-no");
      if (cancel) cancel.textContent = "Cancel";
    }
  });
  await expect.poll(() => player.evaluate((element) =>
    element.shadowRoot?.querySelector(".movi-resume-no")?.textContent,
  )).toBe("From start");
  await expect.poll(() => player.evaluate((element) => (element as HTMLElement & { currentTime: number }).currentTime)).toBe(1200);
  await player.evaluate((element) => {
    const video = element as HTMLElement & { currentTime: number };
    video.currentTime = 2580;
    video.dispatchEvent(new Event("timeupdate"));
    video.currentTime = 0;
    Object.defineProperty(video, "enableSoftwareDecoding", {
      configurable: true,
      value: async () => {
        video.setAttribute("data-software-fallback-attempted", "true");
      },
    });
    video.dispatchEvent(new CustomEvent("errordisplay", {
      bubbles: true,
      composed: true,
      detail: { canRetry: false, canTrySoftware: true, message: "source failed", title: "Playback error" },
    }));
    setTimeout(() => video.dispatchEvent(new CustomEvent("errordisplay", {
      bubbles: true,
      composed: true,
      detail: { canRetry: false, canTrySoftware: false, message: "software decode failed", title: "Playback error" },
    })), 0);
  });
  await expect(player).toHaveAttribute("data-software-fallback-attempted", "true");
  await expect.poll(() => requestedSources.includes("source-2")).toBe(true);
  await expect.poll(() => player.evaluate((element) => (element as HTMLElement & { currentTime: number }).currentTime)).toBe(2580);
  await player.evaluate((element) => {
    const video = element as HTMLElement & { currentTime: number };
    video.currentTime = 0;
    video.dispatchEvent(new Event("timeupdate"));
    video.dispatchEvent(new CustomEvent("errordisplay", {
      bubbles: true,
      composed: true,
      detail: { canRetry: false, canTrySoftware: false, message: "backup source failed", title: "Playback error" },
    }));
  });
  await expect.poll(() => page.evaluate(() => {
    const entries = JSON.parse(localStorage.getItem("movi4u:library:v1") || "[]");
    return entries.find((entry: { key: string }) => entry.key === "movie:453395")?.position;
  })).toBe(0);
  await expect.poll(() => requestedSources.includes("source-3")).toBe(true);
  await expect.poll(() => player.evaluate((element) => (element as HTMLElement & { currentTime: number }).currentTime)).toBe(0);
});

test("unavailable registered source does not fall back to external providers", async ({ page }) => {
  let providerFallbackRequests = 0;
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ error: "Authentication required." }),
  }));
  await page.route("**/api/media/by-tmdb/453395/movie", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      media: { id: "media-453395" },
      sources: [{ id: "source-1", provider: "direct", sourceType: "direct_https", supportsStreaming: true }],
    }),
  }));
  await page.route("**/api/media/media-453395/playback", (route) => route.fulfill({
    status: 502,
    contentType: "application/json",
    body: JSON.stringify({ error: "unavailable" }),
  }));
  await page.route("**/api/vidlink-stream*", (route) => {
    providerFallbackRequests++;
    return route.fulfill({ status: 502, contentType: "application/json", body: "{}" });
  });
  await page.route("**/api/resolve-stream*", (route) => {
    providerFallbackRequests++;
    return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
  });

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/?type=movie&id=453395&title=Doctor%20Strange");
  await expect(page.getByText("No playable source")).toBeVisible();
  expect(providerFallbackRequests).toBe(0);
});

test("media with no registered sources does not fall back to external providers", async ({ page }) => {
  let providerFallbackRequests = 0;
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ error: "Authentication required." }),
  }));
  await page.route("**/api/media/by-tmdb/453395/movie", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ media: { id: "media-453395" }, sources: [] }),
  }));
  await page.route("**/api/vidlink-stream*", (route) => {
    providerFallbackRequests++;
    return route.fulfill({ status: 502, contentType: "application/json", body: "{}" });
  });
  await page.route("**/api/resolve-stream*", (route) => {
    providerFallbackRequests++;
    return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
  });

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/?type=movie&id=453395&title=Doctor%20Strange");
  await expect(page.getByText("No playable source")).toBeVisible();
  expect(providerFallbackRequests).toBe(0);
});

test("legacy tmdb watch links still load metadata and registered sources", async ({ page }) => {
  let detailRequested = false;
  let sourcesRequested = false;
  await page.route("**/api/movie-detail/181928", (route) => {
    detailRequested = true;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        id: 181928,
        title: "Shadow",
        originalTitle: "Shadow",
        posterPath: "/shadow-poster.jpg",
        backdropPath: null,
        releaseDate: "2013-04-26",
        runtime: 160,
        rating: 5.4,
        genres: [],
        language: "te",
        overview: "",
        productionCountries: [],
      }),
    });
  });
  await page.route("**/api/media/by-tmdb/181928/movie", (route) => {
    sourcesRequested = true;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ media: { id: "media-shadow" }, sources: [] }),
    });
  });
  await page.route("**/api/on-demand?*", (route) => route.fulfill({
    status: 404,
    contentType: "application/json",
    body: JSON.stringify({ error: "No sources." }),
  }));
  await page.route("**/api/watchmode-release-dates?*", (route) => route.fulfill({
    status: 404,
    contentType: "application/json",
    body: JSON.stringify({ error: "No release data." }),
  }));

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/?type=movie&title=Shadow&tmdb=181928");
  await expect.poll(() => detailRequested).toBe(true);
  await expect.poll(() => sourcesRequested).toBe(true);
});

test("mobile layout has no document horizontal overflow", async ({ page }) => {
  await page.route("**/api/indexed-media*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ results: [], page: 1, totalPages: 1, totalResults: 0 }),
  }));
  await page.route("**/api/auth/me", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ user: null }),
  }));

  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test("core responsive viewports have no document horizontal overflow", async ({ page }) => {
  test.setTimeout(90000);
  await page.route("**/api/indexed-media*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ results: [], page: 1, totalPages: 1, totalResults: 0 }),
  }));
  await page.route("**/api/auth/me", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ user: null }),
  }));
  for (const viewport of [{ width: 375, height: 812 }, { width: 768, height: 1024 }, { width: 1366, height: 768 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/", { waitUntil: "domcontentloaded", timeout: 30000 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${viewport.width}x${viewport.height} should not overflow horizontally`).toBeLessThanOrEqual(1);
  }
});

test("homepage does not load the player before playback", async ({ page }) => {
  await page.route("**/api/indexed-media*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ results: [], page: 1, totalPages: 1, totalResults: 0 }),
  }));
  await page.route("**/api/auth/me", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ user: null }),
  }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
  expect(await page.evaluate(() => Boolean(customElements.get("movi-player")))).toBe(false);
});

test("iframe player does not expose the NetMirror wrapper as native playback", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({
    status: 404,
    contentType: "application/json",
    body: JSON.stringify({ error: "Not found." }),
  }));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/?type=movie&id=550&imdb=tt0133093&title=Test%20Movie");

  await expect(page.getByRole("button", { name: /NetMirror/i })).toHaveCount(0);
});

test("playback source picker offers Auto, Torrent, Quality, and Speed", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      WebTorrent: class {
        on() {}
        add(_magnet: string, ready: (torrent: unknown) => void) {
          setTimeout(() => ready({
            files: [{
              name: "mock-video.mp4",
              length: 10,
              renderTo: (_video: HTMLVideoElement, done?: (error?: Error | null) => void) => done?.(null),
            }],
            progress: 0,
            downloadSpeed: 0,
          }), 0);
        }
        destroy() {}
      },
    });
  });
  await page.route("**/api/**", (route) => route.fulfill({
    status: 404,
    contentType: "application/json",
    body: JSON.stringify({ error: "Not found." }),
  }));
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ error: "Authentication required." }),
  }));
  await page.route("**/api/media/by-tmdb/550/movie", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      media: { id: "media-550" },
      sources: [
        { id: "catalog-source", provider: "direct", sourceType: "direct_https", label: "Test library source", supportsStreaming: true },
        { id: "torrent-source", provider: "torrent", sourceType: "webtorrent", label: "Test torrent", torrentMagnet: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567", quality: "720p" },
      ],
    }),
  }));
  await page.route("**/api/media/media-550/playback", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      sourceId: "catalog-source",
      playbackType: "direct",
      provider: "direct",
      streamUrl: "/api/stream/catalog-source",
      mimeType: "video/mp4",
    }),
  }));
  await page.route("**/api/embed-probe?*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ available: true }),
  }));

  await page.goto("/?type=movie&id=550&imdb=tt0133093&title=Test%20Movie");
  const sourcePicker = page.getByRole("combobox", { name: "Playback source" });
  await expect(sourcePicker).toHaveValue("auto");
  await expect(sourcePicker.locator("option")).toHaveCount(4);
  await expect(sourcePicker.locator("option")).toHaveText([
    "Auto",
    "Torrent",
    "Quality",
    "Speed",
  ]);
  await expect(sourcePicker.locator('option[value="torrent"]')).toBeEnabled();
  await expect(sourcePicker.locator('option[value="quality"]')).toBeEnabled();
  await expect(sourcePicker.locator('option[value="speed"]')).toBeEnabled();
  const torrentPrivacyNote = page.locator(".watch-torrent-privacy-note");
  await expect(torrentPrivacyNote).toContainText("your IP is visible");
  await expect(page.locator(".watch-stage .watch-torrent-privacy-note")).toHaveCount(0);

  await sourcePicker.selectOption("speed");
  await page.getByRole("button", { name: "Play Test Movie" }).click();
  await expect(page.locator("iframe.watch-iframe")).toBeAttached();
  await expect(page.locator("iframe.watch-iframe")).toHaveAttribute("src", "https://moviesapi.to/movie/550");
  await sourcePicker.selectOption("auto");
  await expect(sourcePicker).toHaveValue("auto");
  await expect(page.locator("iframe.watch-iframe")).toHaveCount(0);
  await sourcePicker.selectOption("speed");
  await page.getByRole("button", { name: "Play Test Movie" }).click();
  await expect(page.locator("iframe.watch-iframe")).toBeAttached();
  await sourcePicker.selectOption("quality");
  await expect(page.locator("iframe.watch-iframe")).toHaveCount(0);
  await sourcePicker.selectOption("torrent");
  await expect(sourcePicker).toHaveValue("torrent");
  await expect(page.locator("video.cine-p2p-player")).toBeVisible();
});

test("Torrent refreshes registered sources and Speed resolves a stream when selected", async ({ page }) => {
  let speedLookups = 0;
  await page.route("**/api/**", (route) => route.fulfill({
    status: 404,
    contentType: "application/json",
    body: JSON.stringify({ error: "Not found." }),
  }));
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ error: "Authentication required." }),
  }));
  await page.route("**/api/media/by-tmdb/550/movie", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ media: { id: "media-550" }, sources: [] }),
  }));
  await page.route("**/api/media/media-550/sources", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ sources: [] }),
  }));
  await page.route("**/api/embed-probe?*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ available: false }),
  }));
  await page.route("**/api/vidlink-stream**", (route) => {
    speedLookups += 1;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ url: "https://stream.invalid/rights-cleared-test.m3u8" }),
    });
  });

  await page.goto("/?type=movie&id=550&title=Test%20Movie");
  await expect(page.getByText(/No playable source/)).toBeVisible();
  const sourcePicker = page.getByRole("combobox", { name: "Playback source" });
  const torrentOption = sourcePicker.locator('option[value="torrent"]');
  const speedOption = sourcePicker.locator('option[value="speed"]');
  await expect(torrentOption).toBeEnabled();
  await expect(speedOption).toBeEnabled();

  await sourcePicker.selectOption("torrent");
  await expect(page.getByRole("status")).toHaveText("No torrent sources found for this title.");
  const lookupsBeforeSpeed = speedLookups;
  await sourcePicker.selectOption("speed");
  await expect.poll(() => speedLookups).toBeGreaterThan(lookupsBeforeSpeed);
  await expect(page.locator("movi-player")).toBeVisible();
  await expect(page.locator(".watch-source-message")).toHaveCount(0);
});

test("theater mode expands the player and subtitles remain usable", async ({ page }) => {
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ error: "Authentication required." }),
  }));
  await page.route("**/api/media/by-tmdb/453395/movie", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      media: { id: "media-453395" },
      sources: [{
        id: "source-1",
        provider: "telegram",
        sourceType: "telegram",
        supportsStreaming: true,
        telegramUrl: "https://t.me/c/1234567890/42",
      }],
    }),
  }));
  await page.route("**/api/media/media-453395/playback", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      playbackToken: "test-token",
      playbackType: "telegram",
      sourceId: "source-1",
      streamUrl: "/api/telegram/stream/source-1?token=test-token&mediaId=media-453395",
      mimeType: "video/mp4",
    }),
  }));
  await page.route("**/api/media/media-453395/subtitles?*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ tracks: [{ id: "en-main", language: "en", label: "English", format: "vtt", default: true, available: true }] }),
  }));
  await page.route("**/api/media/media-453395/subtitles/en-main/content?*", (route) => route.fulfill({
    contentType: "text/vtt",
    body: "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nSynthetic subtitle",
  }));
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/?type=movie&id=453395&title=Doctor%20Strange");
  await expect(page.locator("movi-player")).toBeVisible();
  await expect(page.locator("movi-player source")).toHaveAttribute("type", "video/mp4");
  await expect(page.locator("movi-player")).toHaveAttribute("wasmurl", /\.wasm(?:$|\?)/);
  await expect(page.locator("movi-player")).toHaveAttribute("controlslist", "noquality");
  const stage = page.locator(".watch-stage");
  const normalWidth = await stage.evaluate((element) => element.getBoundingClientRect().width);
  const theaterButton = page.getByRole("button", { name: "Enter theater mode" });
  await expect(theaterButton).toBeVisible();
  await theaterButton.click();
  await expect(page.locator(".watch-shell")).toHaveClass(/is-theater-mode/);
  await expect(page.getByRole("button", { name: "Exit theater mode" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => stage.evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThan(normalWidth);
  await page.getByRole("button", { name: "Exit theater mode" }).click();
  await expect(page.locator(".watch-shell")).not.toHaveClass(/is-theater-mode/);
  await expect.poll(() => page.locator("movi-player").evaluate((element) => {
    const qualityControl = element.shadowRoot?.querySelector(".movi-quality-container");
    return qualityControl ? getComputedStyle(qualityControl).display : null;
  })).toBe("none");
  await expect(page.getByRole("link", { name: "Open in Telegram" })).toHaveAttribute(
    "href",
    "https://t.me/c/1234567890/42",
  );
  const subtitleSelect = page.getByRole("combobox", { name: "Subtitle track" });
  await expect(subtitleSelect).toBeVisible();
  await subtitleSelect.selectOption("en-main");
  await expect(subtitleSelect).toHaveValue("en-main");
  await subtitleSelect.selectOption("off");
  await expect(subtitleSelect).toHaveValue("off");

  await page.setViewportSize({ width: 375, height: 812 });
  const mobileLayout = await page.evaluate(() => {
    const stage = document.querySelector(".watch-stage")!.getBoundingClientRect();
    const back = document.querySelector(".watch-player-topbar > .watch-player-icon-btn")!.getBoundingClientRect();
    const actions = document.querySelector(".watch-player-top-actions")!.getBoundingClientRect();
    return {
      backTop: back.top,
      actionsTop: actions.top,
      actionsRight: actions.right,
      stageRight: stage.right,
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
    };
  });
  expect(mobileLayout.actionsTop).toBeGreaterThan(mobileLayout.backTop);
  expect(mobileLayout.actionsRight).toBeLessThanOrEqual(mobileLayout.stageRight + 1);
  expect(mobileLayout.documentWidth).toBeLessThanOrEqual(mobileLayout.viewportWidth);
});

test("player exposes distinct codec variants with bitrate labels", async ({ page }) => {
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ error: "Authentication required." }),
  }));
  await page.route("**/api/media/by-tmdb/550/movie", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      media: { id: "media-550" },
      sources: [
        {
          id: "source-1080-hq",
          provider: "direct",
          sourceType: "direct_https",
          quality: "1080p HQ",
          resolution: "1080p",
          originalFilename: "Movie.1080p.HQ.H264.mp4",
          fileSize: 3_690_000_000,
          duration: 7200,
          supportsStreaming: true,
        },
        {
          id: "source-1080",
          provider: "direct",
          sourceType: "direct_https",
          quality: "1080p",
          resolution: "1080p",
          originalFilename: "Movie.1080p.WEB-DL.mp4",
          fileSize: 2_700_000_000,
          duration: 7200,
          supportsStreaming: true,
        },
        {
          id: "source-1080-hevc",
          provider: "direct",
          sourceType: "direct_https",
          quality: "1080p",
          resolution: "1080p",
          originalFilename: "Movie.1080p.HEVC.H265.mkv",
          fileSize: 1_800_000_000,
          duration: 7200,
          supportsStreaming: true,
        },
        {
          id: "source-720",
          provider: "direct",
          sourceType: "direct_https",
          quality: "720p",
          resolution: "720p",
          originalFilename: "Movie.720p.H264.mp4",
          fileSize: 1_350_000_000,
          duration: 7200,
          supportsStreaming: true,
        },
      ],
    }),
  }));
  await page.route("**/api/media/media-550/playback", async (route) => {
    const sourceId = route.request().postDataJSON()?.sourceId || "";
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        playbackToken: `token-${sourceId}`,
        playbackType: "direct",
        sourceId,
        streamUrl: `/api/playback/media-550/stream/${sourceId}?token=test`,
        mimeType: "video/mp4",
      }),
    });
  });
  await page.route("**/api/media/media-550/subtitles?*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ tracks: [] }),
  }));
  await page.route("**/api/playback/media-550/stream/**", (route) => route.fulfill({
    status: 200,
    contentType: "video/mp4",
    body: Buffer.from([0, 1, 2, 3]),
  }));
  await page.route("**/api/movie-detail/550", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ title: "Variant Movie", runtime: 120 }),
  }));

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/?type=movie&id=550&title=Variant%20Movie");

  const player = page.locator("movi-player");
  const rungs = player.locator(":scope > source");
  await expect(rungs).toHaveCount(4);
  await expect(player).toHaveAttribute("engine", "native wasm");
  const defaultRung = player.locator(":scope > source[data-default]");
  await expect(defaultRung).toHaveCount(1);
  await expect(defaultRung).toHaveAttribute("data-codec", "avc1");
  await expect(rungs.nth(0)).toHaveAttribute("data-label", "1080p HQ H.264 · 4.1 Mbps");
  await expect(rungs.nth(1)).toHaveAttribute("data-label", "1080p · 3.0 Mbps");
  await expect(rungs.nth(2)).toHaveAttribute("data-label", "1080p HEVC · 2.0 Mbps");
  await expect(rungs.nth(3)).toHaveAttribute("data-label", "720p H.264 · 1.5 Mbps");
  await expect(rungs.nth(2)).toHaveAttribute("data-codec", "hvc1");

  const qualityButton = player.locator(".movi-quality-btn");
  await qualityButton.click();
  const qualityLabels = player.locator(".movi-quality-item .movi-quality-label");
  await expect(qualityLabels).toHaveCount(5);
  await expect(qualityLabels.filter({ hasText: "1080p HQ H.264" })).toHaveCount(1);
  await expect(qualityLabels.filter({ hasText: "1080p HEVC" })).toHaveCount(1);
  await expect(qualityLabels.filter({ hasText: /^1080p · 3\.0 Mbps$/ })).toHaveCount(1);
  const hevcOption = player.locator(".movi-quality-item").filter({ hasText: "1080p HEVC" });
  const hevcTrackId = await hevcOption.getAttribute("data-track-id");
  await player.evaluate((element) => {
    element.addEventListener("qualitychange", (event) => {
      const trackId = (event as CustomEvent<{ trackId?: string }>).detail?.trackId || "";
      element.setAttribute("data-last-quality-change", trackId);
    }, { once: true });
  });
  await hevcOption.click();
  await expect(player).toHaveAttribute("data-last-quality-change", hevcTrackId || "");
});

test("player keeps Auto available without duplicate app-driven buffering switches", async ({ page }) => {
  test.setTimeout(60000);
  await page.addInitScript(() => localStorage.setItem("movi:quality-auto", "1"));
  let downloadSourceId = "";
  const artworkQueries: string[] = [];
  const artworkRequests: string[] = [];
  const playbackSourceIds: string[] = [];
  const telemetrySourceIds: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/catalog")) artworkRequests.push(request.url());
  });
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ error: "Authentication required." }),
  }));
  await page.route("**/api/indexed-media*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      results: [
        {
          id: "media-777",
          tmdbId: 777,
          mediaType: "movie",
          title: "Sidebar Poster Test",
          releaseYear: 2025,
          overview: "",
          sourceCount: 1,
          posterPath: "https://image.tmdb.org/t/p/w500/sidebar-poster.jpg",
        },
        {
          id: "media-778",
          tmdbId: 778,
          mediaType: "movie",
          title: "No Backdrop Poster Test",
          releaseYear: 2025,
          overview: "",
          sourceCount: 1,
          posterPath: "https://image.tmdb.org/t/p/w500/no-backdrop-poster.jpg",
        },
        {
          id: "media-779",
          tmdbId: null,
          mediaType: "movie",
          title: "Artwork Lookup Without ID",
          releaseYear: 2026,
          overview: "",
          sourceCount: 1,
        },
      ],
      page: 1,
      totalPages: 1,
      totalResults: 3,
    }),
  }));
  await page.route("**/api/movie-detail/777", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ posterPath: "/sidebar-poster.jpg", backdropPath: "/sidebar-landscape.jpg", rating: 7 }),
  }));
  await page.route("**/api/movie-detail/778", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ posterPath: "/no-backdrop-poster.jpg", backdropPath: null, rating: 6 }),
  }));
  await page.route("**/api/catalog**", (route) => {
    const query = new URL(route.request().url()).searchParams.get("query");
    if (query) artworkQueries.push(query);
    const results = query === "Artwork Lookup Without ID"
      ? [{
          id: 779,
          title: "Artwork Lookup Without ID",
          releaseDate: "2026-03-01",
          posterPath: "/artwork-poster.jpg",
          backdropPath: "/artwork-landscape.jpg",
        }]
      : query === "No Backdrop Poster Test"
        ? []
        : [
            { id: 1, title: "The Odyssey", releaseDate: "2026-01-01", posterPath: null },
            { id: 2, title: "Mortal Kombat II", releaseDate: "2025-01-01", posterPath: null },
          ];
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ results }),
    });
  });
  await page.route("**/api/media/by-tmdb/453395/movie", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      media: { id: "media-453395" },
      sources: [
        { id: "source-1080", provider: "direct", sourceType: "direct_https", quality: "1440p", resolution: "1440p", language: "Hindi", label: "Instant DL", fileSize: Math.round(3.89 * 1024 ** 3), originalFilename: "Por.Thozil.2023.1440p.SONY.WEB-DL.Tamil.DDP.5.1.Atmos.448K.HEVC.H265-JeRi.mkv", supportsStreaming: false },
        { id: "source-stream-1080", provider: "telegram", sourceType: "telegram", quality: "1080p", resolution: "1080p", language: "Hindi", container: "mp4", fileSize: 2 * 1024 ** 3, supportsStreaming: true },
        { id: "source-720", provider: "telegram", sourceType: "telegram", quality: "720p", resolution: "720p", language: "English", container: "mkv", fileSize: 1024 ** 3, label: "Ramayan", supportsStreaming: false },
        { id: "source-stream-720-filename", provider: "direct", sourceType: "direct_https", language: "Hindi", label: "Video file", originalFilename: "Ramayan.720p.WEB-DL.mkv", supportsStreaming: true },
        { id: "source-480-a", provider: "telegram", sourceType: "telegram", quality: "480p", resolution: "480p", language: "Hindi", label: "mobile A", supportsStreaming: true },
        { id: "source-480-b", provider: "telegram", sourceType: "telegram", quality: "480p", resolution: "480p", language: "Hindi", label: "mobile B", supportsStreaming: true },
        { id: "source-480-c", provider: "telegram", sourceType: "telegram", quality: "480p", resolution: "480p", language: "Hindi", label: "mobile C", supportsStreaming: true },
      ],
    }),
  }));
  await page.route("**/api/media/media-453395/playback", async (route) => {
    const body = route.request().postDataJSON();
    const sourceId = body?.sourceId;
    if (typeof sourceId === "string") playbackSourceIds.push(sourceId);
    const backupSourceIds: Record<string, string> = {
      "source-480-a": "source-480-b",
      "source-480-b": "source-480-c",
      "source-480-c": "source-480-a",
    };
    const resolvedSourceId = backupSourceIds[sourceId] || sourceId;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        playbackToken: `test-${sourceId}`,
        playbackType: "telegram",
        sourceId: resolvedSourceId,
        streamUrl: `/api/telegram/stream/${resolvedSourceId}?token=test&mediaId=media-453395`,
        mimeType: "video/mp4",
      }),
    });
  });
  await page.route("**/api/telegram/stream/**", (route) => route.fulfill({
    status: 200,
    contentType: "video/mp4",
    body: Buffer.from([0, 1, 2, 3]),
  }));
  await page.route("**/api/playback/telemetry", async (route) => {
    const sourceId = route.request().postDataJSON()?.sourceId;
    if (typeof sourceId === "string") telemetrySourceIds.push(sourceId);
    await route.fulfill({ status: 204 });
  });
  await page.route("**/api/media/media-453395/subtitles?*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ tracks: [] }),
  }));
  await page.route("**/api/media/media-453395/download", async (route) => {
    downloadSourceId = route.request().postDataJSON()?.sourceId || "";
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        downloadUrl: "/api/playback/media-453395/stream/source-1080?token=download-token&download=1",
      }),
    });
  });
  await page.route("**/api/playback/media-453395/stream/source-1080?*", (route) => route.fulfill({
    status: 200,
    contentType: "video/mp4",
    headers: { "Content-Disposition": 'attachment; filename="Ramayan.mp4"' },
    body: Buffer.from([0]),
  }));
  await page.route("**/api/movie-detail/453395", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      id: 453395,
      title: "Ramayan",
      tagline: "An ancient epic",
      posterPath: null,
      backdropPath: null,
      releaseDate: "2026-01-01",
      runtime: 180,
      rating: 7.4,
      genres: ["Adventure", "Fantasy"],
      language: "hi",
      overview: "A story of duty and destiny.",
      director: "Nitesh Tiwari",
      cast: [{ id: 1, name: "Ranbir Kapoor", character: "Ram", profilePath: null }],
      recommendations: [{
        id: 999,
        mediaType: "movie",
        title: "The Odyssey",
        posterPath: "/recommendation-poster.jpg",
        backdropPath: "/recommendation-backdrop.jpg",
        releaseDate: "2026-01-01",
        rating: 7.8,
        language: "en",
      }],
    }),
  }));
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/?type=movie&id=453395&title=Ramayan");
  const player = page.locator("movi-player");
  const qualityRungs = player.locator(":scope > source");
  await expect(player).toHaveAttribute("buffersize", "250", { timeout: 20000 });
  await expect(player).toHaveAttribute("backgroundplay", "");
  await expect(player).toHaveAttribute("thumb", "");
  await expect(qualityRungs).toHaveCount(3);
  await expect(qualityRungs.nth(0)).toHaveAttribute("data-height", "1080");
  await expect(qualityRungs.nth(1)).toHaveAttribute("data-height", "720");
  await expect(qualityRungs.nth(2)).toHaveAttribute("data-height", "480");
  await expect(qualityRungs.nth(0)).toHaveAttribute("data-bandwidth", /^\d+$/);
  await expect(qualityRungs.nth(1)).toHaveAttribute("data-bandwidth", /^\d+$/);
  expect(playbackSourceIds.filter((sourceId) => sourceId.startsWith("source-480-"))).toHaveLength(1);
  await expect(page.getByRole("combobox", { name: "Select video quality" })).toHaveCount(0);
  const qualityButton = player.locator(".movi-quality-btn");
  await expect(qualityButton).toBeVisible();
  await expect(player.locator(".movi-settings-btn-badge")).toBeHidden();
  const qualityControlLayout = await player.evaluate((element) => {
    const root = element.shadowRoot;
    const quality = root?.querySelector(".movi-quality-container");
    const audio = root?.querySelector(".movi-audio-track-container");
    const lock = root?.querySelector(".movi-player-lock-btn");
    return {
      inControlsBar: Boolean(quality?.closest(".movi-controls-bar")),
      besideAudioSelection: Boolean(audio?.nextElementSibling === quality),
      lockInControlsBar: Boolean(lock?.closest(".movi-controls-bar")),
    };
  });
  expect(qualityControlLayout).toEqual({
    inControlsBar: true,
    besideAudioSelection: true,
    lockInControlsBar: true,
  });
  const lockButton = page.getByRole("button", { name: "Lock player controls" });
  await expect(lockButton).toBeVisible();
  await player.evaluate((element) => {
    let playhead = 42;
    let paused = true;
    Object.defineProperties(element, {
      currentTime: {
        configurable: true,
        get: () => playhead,
        set: (value: number) => { playhead = value; },
      },
      duration: { configurable: true, value: 180 },
      paused: { configurable: true, get: () => paused },
      play: {
        configurable: true,
        value: () => {
          paused = false;
          return Promise.resolve();
        },
      },
      pause: {
        configurable: true,
        value: () => { paused = true; },
      },
    });
  });
  await lockButton.press("Space");
  await expect(page.getByRole("button", { name: "Unlock player controls" })).toBeVisible();
  await expect(player).toHaveAttribute("data-controls-locked", "true");
  await page.locator(".cine-player-shell").focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("k");
  await expect.poll(() => player.evaluate((element) => element.currentTime)).toBe(42);
  await expect.poll(() => player.evaluate((element) => element.paused)).toBe(true);
  const unlockButton = page.getByRole("button", { name: "Unlock player controls" });
  await unlockButton.press("Space");
  await expect(player).not.toHaveAttribute("data-controls-locked");

  await player.evaluate((element) => {
    let playhead = 42;
    let paused = true;
    Object.defineProperties(element, {
      currentTime: {
        configurable: true,
        get: () => playhead,
        set: (value: number) => { playhead = value; },
      },
      duration: { configurable: true, value: 180 },
      paused: { configurable: true, get: () => paused },
      play: {
        configurable: true,
        value: () => {
          paused = false;
          return Promise.resolve();
        },
      },
      pause: {
        configurable: true,
        value: () => { paused = true; },
      },
    });
  });
  await page.locator(".cine-player-shell").focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => player.evaluate((element) => element.currentTime)).toBe(47);
  await page.keyboard.press("k");
  await expect.poll(() => player.evaluate((element) => element.paused)).toBe(false);
  await page.keyboard.press("k");
  await expect.poll(() => player.evaluate((element) => element.paused)).toBe(true);
  await player.evaluate((element) => {
    for (const property of ["currentTime", "duration", "paused", "play", "pause"]) {
      Reflect.deleteProperty(element, property);
    }
  });

  const qualityLabels = player.locator(".movi-quality-item .movi-quality-label");
  await qualityButton.click();
  await expect(qualityLabels).toHaveCount(4);
  await expect(qualityLabels.nth(0)).toContainText("Auto");
  await expect(qualityLabels.nth(1)).toContainText("1080p");
  await expect(qualityLabels.nth(2)).toContainText("720p");
  await expect(qualityLabels.nth(3)).toHaveText("480p");
  await expect(player.locator('.movi-quality-item[data-src="__auto__"]')).not.toHaveClass(/movi-quality-active/);
  await expect.poll(() => player.evaluate((element) => element.classList.contains("movi-native-video"))).toBe(true);
  await player.locator('.movi-quality-item[data-src="__auto__"]').click();
  await expect.poll(() => player.evaluate((element) => {
    const engine = (element as HTMLElement & { player?: { isAutoQuality?: () => boolean } }).player;
    return engine?.isAutoQuality?.() ?? false;
  })).toBe(true);
  const appRecoverySwitches = await player.evaluate((element) => {
    const engine = (element as HTMLElement & {
      player?: {
        isAutoQuality?: () => boolean;
        switchVideoRenditionInPlace?: (url: string) => Promise<boolean>;
      };
    }).player;
    if (!engine) throw new Error("Player engine is not ready.");
    const originalSwitch = engine.switchVideoRenditionInPlace;
    let switchCount = 0;
    Object.defineProperty(engine, "switchVideoRenditionInPlace", {
      configurable: true,
      value: async () => {
        switchCount += 1;
        return true;
      },
    });
    element.classList.add("is-buffering");
    element.dispatchEvent(new CustomEvent("qualitychange", { detail: { auto: true } }));
    element.classList.remove("is-buffering");
    Object.defineProperty(engine, "switchVideoRenditionInPlace", {
      configurable: true,
      value: originalSwitch,
    });
    return switchCount;
  });
  expect(appRecoverySwitches).toBe(0);
  await qualityButton.click();
  const requested1080Src = await qualityRungs.nth(0).getAttribute("src");
  await player.locator(`.movi-quality-item[data-src="${requested1080Src}"]`).click();
  await expect.poll(() => player.evaluate((element, source) =>
    Boolean(element.shadowRoot?.querySelector(`.movi-quality-item[data-src="${source}"]`)?.classList.contains("movi-quality-active"))
  , requested1080Src)).toBe(true);
  const downloadSourceSelect = page.getByRole("combobox", { name: "Download source" });
  await expect(downloadSourceSelect).toBeVisible();
  await expect(downloadSourceSelect.locator("option")).toHaveCount(7);
  await expect(downloadSourceSelect.locator("option").nth(0)).toContainText("Instant DL");
  await expect(downloadSourceSelect.locator("option").nth(0)).toContainText("1440p");
  await expect(downloadSourceSelect.locator('option[value="source-720"]')).toContainText("Ramayan");
  await expect(downloadSourceSelect.locator('option[value="source-480-a"]')).toContainText("Size not reported");
  const sourceFacts = page.locator(".watch-source-facts");
  await expect(sourceFacts).toContainText("Download quality: 1440p");
  await expect(sourceFacts).toContainText("File size: 3.9 GB");
  await expect(sourceFacts).toContainText("Por.Thozil.2023.1440p.SONY.WEB-DL.Tamil.DDP.5.1.Atmos.448K.HEVC.H265-JeRi.mkv");
  await expect(page.getByText("Hindi, English")).toBeVisible();
  await expect(page.getByRole("complementary", { name: "More like this" })).toBeVisible();
  const posterOnlyCard = page.getByRole("link", { name: /Sidebar Poster Test/ });
  await expect(posterOnlyCard.locator(".watch-related-thumb")).toHaveCSS("aspect-ratio", "16 / 9");
  await expect(posterOnlyCard.locator(".watch-related-landscape")).toHaveAttribute(
    "src",
    "https://image.tmdb.org/t/p/w300/sidebar-landscape.jpg",
  );
  const noBackdropCard = page.getByRole("link", { name: /No Backdrop Poster Test/ });
  await expect(noBackdropCard.locator(".watch-related-thumb img")).toHaveCount(0);
  await expect(noBackdropCard.locator(".watch-related-thumb-fallback")).toBeVisible();
  await expect.poll(() => artworkRequests).not.toEqual([]);
  await expect.poll(() => artworkQueries).toContain("Artwork Lookup Without ID");
  const artworkWithoutId = page.getByRole("link", { name: /Artwork Lookup Without ID/ });
  await expect(artworkWithoutId.locator(".watch-related-landscape")).toHaveAttribute(
    "src",
    "https://image.tmdb.org/t/p/w300/artwork-landscape.jpg",
  );
  const sidebarBackdropCard = page.getByRole("link", { name: /The Odyssey/ }).first();
  await expect(sidebarBackdropCard.locator(".watch-related-thumb")).toHaveCSS("aspect-ratio", "16 / 9");
  await expect(sidebarBackdropCard.locator(".watch-related-landscape")).toHaveAttribute(
    "src",
    "https://image.tmdb.org/t/p/w300/recommendation-backdrop.jpg",
  );
  await expect(page.getByText("A backup authorized source is being used.")).toHaveCount(0);
  await expect(downloadSourceSelect).toHaveValue("source-1080");

  await expect(sourceFacts).toContainText("Download quality: 1440p");
  await downloadSourceSelect.selectOption("source-720");
  await expect(sourceFacts).toContainText("Download quality: 720p");
  await expect(sourceFacts).toContainText("File size: 1.0 GB");
  await expect(page.getByRole("heading", { name: "Ramayan" })).toBeVisible();
  await expect(page.getByText("Ranbir Kapoor")).toBeVisible();
  const titleInfo = page.getByRole("region", { name: "Title information" });
  await expect(titleInfo.getByText("Hindi", { exact: true })).toBeVisible();
  await expect(titleInfo.getByText("English", { exact: true })).toBeVisible();
  await downloadSourceSelect.selectOption("source-1080");
  await expect(titleInfo.getByRole("button", { name: "Download" })).toBeVisible();
  const recommendation = page.getByRole("link", { name: /The Odyssey/ }).first();
  await expect(recommendation).toHaveAttribute("href", /type=movie.*id=999/);

  const shell = page.locator(".m4u-page-shell");
  const scrollMetrics = await shell.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
  expect(scrollMetrics.scrollHeight).toBeGreaterThan(scrollMetrics.clientHeight);
  await shell.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(page.getByRole("contentinfo")).toBeInViewport();

  const playerLayout = await page.locator(".cine-media-player").evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return {
      position: getComputedStyle(element).position,
      width: bounds.width,
      height: bounds.height,
      viewportWidth: window.innerWidth,
    };
  });
  expect(playerLayout.position).toBe("absolute");
  expect(playerLayout.width).toBeLessThan(playerLayout.viewportWidth);
  expect(Math.abs(playerLayout.width / playerLayout.height - 16 / 9)).toBeLessThan(0.03);

  for (const viewport of [
    { width: 1912, height: 972 },
    { width: 1536, height: 768 },
    { width: 768, height: 1024 },
    { width: 375, height: 812 },
  ]) {
    await page.setViewportSize(viewport);
    const layout = await page.evaluate(() => {
      const primary = document.querySelector(".watch-primary")!.getBoundingClientRect();
      const sidebar = document.querySelector(".watch-sidebar")!.getBoundingClientRect();
      const stage = document.querySelector(".watch-stage")!.getBoundingClientRect();
      const details = document.querySelector(".watch-info-card")!.getBoundingClientRect();
      const poster = document.querySelector<HTMLElement>(".watch-info-poster")!;
      const relatedThumb = document.querySelector<HTMLElement>(".watch-related-thumb")!;
      return {
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        primaryRight: primary.right,
        primaryBottom: primary.bottom,
        sidebarLeft: sidebar.left,
        sidebarTop: sidebar.top,
        stageRight: stage.right,
        detailsRight: details.right,
        posterDisplay: getComputedStyle(poster).display,
        relatedThumbAspectRatio: getComputedStyle(relatedThumb).aspectRatio,
      };
    });
    expect(layout.overflow, `Watch page should not overflow at ${viewport.width}px`).toBeLessThanOrEqual(1);
    expect(layout.stageRight, `Player should stay inside the main column at ${viewport.width}px`)
      .toBeLessThanOrEqual(layout.primaryRight + 1);
    expect(layout.detailsRight, `Details should stay inside the main column at ${viewport.width}px`)
      .toBeLessThanOrEqual(layout.primaryRight + 1);
    expect(layout.posterDisplay, `Poster should be hidden at ${viewport.width}px`)
      .toBe(viewport.width <= 900 ? "none" : "block");
    expect(layout.relatedThumbAspectRatio, `Related thumbnails should be horizontal at ${viewport.width}px`)
      .toBe("16 / 9");
    if (viewport.width > 1000) {
      expect(layout.primaryRight, `Columns should not overlap at ${viewport.width}px`)
        .toBeLessThanOrEqual(layout.sidebarLeft + 1);
    } else {
      expect(layout.sidebarTop, `Sidebar should stack after the main column at ${viewport.width}px`)
        .toBeGreaterThanOrEqual(layout.primaryBottom);
    }
  }

  for (const viewport of [
    { width: 1366, height: 768 },
    { width: 768, height: 1024 },
    { width: 375, height: 812 },
  ]) {
    await page.setViewportSize(viewport);
    const navbarLayer = await page.evaluate(() => {
      const stage = document.querySelector<HTMLElement>(".watch-stage")!;
      const playerShell = document.querySelector<HTMLElement>(".cine-player-shell")!;
      const alert = document.createElement("div");
      alert.className = "cine-playback-error";
      alert.innerHTML = "<strong>Playback error</strong><span>Test alert</span>";
      playerShell.append(alert);

      const stageRect = stage.getBoundingClientRect();
      const alertRect = alert.getBoundingClientRect();
      const contained = alertRect.left >= stageRect.left &&
        alertRect.right <= stageRect.right &&
        alertRect.top >= stageRect.top &&
        alertRect.bottom <= stageRect.bottom;
      alert.remove();
      return contained;
    });
    expect(navbarLayer, `Playback alert should stay inside the player at ${viewport.width}px`).toBe(true);
  }

  await page.setViewportSize({ width: 768, height: 1024 });
  const shellAtMobile = page.locator(".m4u-page-shell");
  await shellAtMobile.evaluate((element) => {
    element.scrollTop = 0;
  });
  const menuButton = page.getByRole("button", { name: "Open navigation menu" });
  await expect(menuButton).toBeVisible();
  await menuButton.click();
  await expect(page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Discover" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Library" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Open navigation menu" })).toHaveAttribute("aria-expanded", "false");

  const mobileRecommendations = await page.locator(".watch-related-list").evaluate((element) => ({
    display: getComputedStyle(element).display,
    columns: getComputedStyle(element).gridTemplateColumns.split(" ").length,
    posterRatio: getComputedStyle(element.querySelector(".watch-related-thumb")!).aspectRatio,
  }));
  expect(mobileRecommendations.display).toBe("grid");
  expect(mobileRecommendations.columns).toBe(4);
  expect(mobileRecommendations.posterRatio).toBe("16 / 9");

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByRole("combobox", { name: "Download source" }).selectOption("source-1080");
  await page.getByRole("button", { name: "Play source" }).click();
  await expect.poll(() => playbackSourceIds.includes("source-1080")).toBe(true);
  await expect.poll(() => telemetrySourceIds.includes("source-1080")).toBe(true);

  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download" }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe("Ramayan.mp4");
  expect(downloadSourceId).toBe("source-1080");
});

test("registered playback prefers H.264 and recovers from player error displays", async ({ page }) => {
  const playbackSourceIds: string[] = [];
  let telegramAuthorizationAttempts = 0;
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ error: "Authentication required." }),
  }));
  await page.route("**/api/media/by-tmdb/453395/movie", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      media: { id: "media-453395" },
      sources: [
        {
          id: "source-hevc",
          provider: "direct",
          sourceType: "direct_https",
          quality: "1080p",
          resolution: "1080p",
          originalFilename: "Example.1080p.x265.mkv",
          container: "mkv",
          supportsStreaming: true,
        },
        {
          id: "source-h264",
          provider: "direct",
          sourceType: "direct_https",
          quality: "1080p",
          resolution: "1080p",
          originalFilename: "Example.1080p.x264.mp4",
          container: "mp4",
          supportsStreaming: true,
        },
        {
          id: "source-telegram",
          provider: "telegram",
          sourceType: "telegram",
          quality: "1080p",
          resolution: "1080p",
          container: "mp4",
          supportsStreaming: true,
        },
      ],
    }),
  }));
  await page.route("**/api/media/media-453395/playback", async (route) => {
    const sourceId = route.request().postDataJSON()?.sourceId;
    if (typeof sourceId === "string") playbackSourceIds.push(sourceId);
    if (sourceId === "source-telegram") {
      telegramAuthorizationAttempts += 1;
      if (telegramAuthorizationAttempts === 1) {
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: "Temporary source authorization failure." }),
        });
        return;
      }
    }
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        playbackToken: `test-${sourceId}`,
        playbackType: "direct",
        sourceId,
        streamUrl: `/api/playback/media-453395/stream/${sourceId}?token=test`,
        mimeType: "video/mp4",
      }),
    });
  });
  await page.route("**/api/media/media-453395/subtitles?*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ tracks: [] }),
  }));
  await page.route("**/api/playback/media-453395/stream/**", (route) => route.fulfill({
    status: 200,
    contentType: "video/mp4",
    body: Buffer.from([0, 1, 2, 3]),
  }));

  await page.goto("/?type=movie&id=453395&title=Codec%20test");
  const player = page.locator("movi-player");
  await expect(player).toBeVisible();
  await expect.poll(() => playbackSourceIds.length).toBeGreaterThanOrEqual(1);
  expect(playbackSourceIds[0]).toBe("source-h264");

  const playbackRequestsBeforeSoftwareFallback = playbackSourceIds.length;
  await player.evaluate((element) => {
    Object.defineProperty(element, "enableSoftwareDecoding", {
      configurable: true,
      value: () => {
        element.setAttribute("data-software-fallback", "true");
        return Promise.resolve();
      },
    });
    element.dispatchEvent(new CustomEvent("errordisplay", {
      bubbles: true,
      detail: {
        title: "Playback Error",
        message: "The decoder stopped producing frames.",
        canRetry: false,
        canTrySoftware: true,
      },
    }));
  });
  await expect(player).toHaveAttribute("data-software-fallback", "true");
  expect(playbackSourceIds).toHaveLength(playbackRequestsBeforeSoftwareFallback);

  await player.evaluate((element) => {
    element.dispatchEvent(new CustomEvent("errordisplay", {
      bubbles: true,
      detail: {
        title: "Network Error",
        message: "Could not load this source.",
        canRetry: true,
        canTrySoftware: false,
      },
    }));
  });
  await expect.poll(() => playbackSourceIds.length).toBeGreaterThanOrEqual(2);
  expect(playbackSourceIds[1]).toBe("source-hevc");
  await expect.poll(() => player.locator(":scope > source[data-default]").getAttribute("src"))
    .toContain("source-hevc");

  await player.evaluate((element) => {
    element.dispatchEvent(new CustomEvent("errordisplay", {
      bubbles: true,
      detail: {
        title: "Network Error",
        message: "Could not load this source.",
        canRetry: true,
        canTrySoftware: false,
      },
    }));
  });
  await expect.poll(() => playbackSourceIds.length).toBeGreaterThanOrEqual(3);
  expect(playbackSourceIds[2]).toBe("source-telegram");
  await expect.poll(() => player.locator(":scope > source[data-default]").getAttribute("src"))
    .toContain("source-telegram");
  await expect(page.locator(".cine-playback-error")).toHaveCount(0);
});
