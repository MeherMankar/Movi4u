import { test, expect } from "@playwright/test";

test("catalog and movie detail route render with mocked API", async ({ page }) => {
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

test("library view renders cleanly", async ({ page }) => {
  await page.route("**/api/auth/me", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ user: null }),
  }));

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/?library=1");
  await expect(page.getByRole("heading", { name: "Your library" })).toBeVisible();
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

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
