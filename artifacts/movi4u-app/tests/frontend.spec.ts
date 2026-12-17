import { test, expect } from "@playwright/test";

test("catalog and movie detail route render with mocked API", async ({ page }) => {
  await page.route("**/api/catalog*", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        results: [{ id: 550, title: "Fight Club", overview: "Test overview", posterPath: null, releaseDate: "1999-10-15", voteAverage: 8.4, originalLanguage: "en", genreIds: [18] }],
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

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/");
  await expect(page.getByText("Fight Club").first()).toBeVisible();
  await page.evaluate(() => {
    window.history.pushState({}, "", "/movie/550");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page.getByRole("heading", { name: "Fight Club" })).toBeVisible();
  await expect(page.getByRole("button", { name: "No authorized source" })).toBeDisabled();
});

test("mobile layout has no document horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
