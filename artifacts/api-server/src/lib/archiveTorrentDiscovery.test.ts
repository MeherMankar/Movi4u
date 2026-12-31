import assert from "node:assert/strict";
import test from "node:test";
import { searchArchivePublicDomainTorrents } from "./archiveTorrentDiscovery";

const publicDomainLicense = "https://creativecommons.org/publicdomain/zero/1.0/";

function mockArchiveFetch() {
  const requestedUrls: URL[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = input instanceof URL ? input : new URL(String(input));
    requestedUrls.push(url);
    if (url.hostname !== "archive.org") throw new Error(`Unexpected host: ${url.hostname}`);

    if (url.pathname === "/advancedsearch.php") {
      return Response.json({
        response: {
          docs: [
            { identifier: "big-buck-bunny", title: "Big Buck Bunny", licenseurl: publicDomainLicense },
            { identifier: "cam-release", title: "Cam Release", licenseurl: publicDomainLicense },
            { identifier: "image-only", title: "Image Only", licenseurl: publicDomainLicense },
            { identifier: "metadata-unavailable", title: "Unknown Video", licenseurl: publicDomainLicense },
            { identifier: "wrong-license", title: "Big Buck Bunny", licenseurl: "https://example.com/license" },
          ],
        },
      });
    }

    if (url.pathname === "/metadata/big-buck-bunny") {
      return Response.json({
        metadata: {
          identifier: "big-buck-bunny",
          mediatype: "movies",
          title: "Big Buck Bunny",
          year: 2008,
          licenseurl: publicDomainLicense,
        },
        files: [
          { name: "big-buck-bunny_archive.torrent", btih: "a".repeat(40) },
          { name: "big-buck-bunny.mp4" },
        ],
      });
    }
    if (url.pathname === "/metadata/cam-release") {
      return Response.json({
        metadata: {
          identifier: "cam-release",
          mediatype: "movies",
          title: "Movie CamRip",
          licenseurl: publicDomainLicense,
        },
        files: [
          { name: "cam-release_archive.torrent", btih: "b".repeat(40) },
          { name: "movie.mkv" },
        ],
      });
    }
    if (url.pathname === "/metadata/image-only") {
      return Response.json({
        metadata: {
          identifier: "image-only",
          mediatype: "movies",
          title: "Image Only",
          licenseurl: publicDomainLicense,
        },
        files: [
          { name: "image-only_archive.torrent", btih: "c".repeat(40) },
          { name: "poster.jpg" },
        ],
      });
    }
    if (url.pathname === "/metadata/metadata-unavailable") {
      return new Response("Unavailable", { status: 503 });
    }

    return new Response("Not found", { status: 404 });
  };
  return { fetchImpl, requestedUrls };
}

test("returns only metadata-verified public-domain Archive.org torrents", async () => {
  const { fetchImpl } = mockArchiveFetch();
  const { torrents: results, unavailableCount } = await searchArchivePublicDomainTorrents("Big Buck Bunny", fetchImpl);

  assert.equal(results.length, 1);
  assert.equal(unavailableCount, 1);
  assert.equal(results[0].licenseName, "CC0 1.0");
  assert.equal(results[0].year, "2008");
  assert.match(results[0].magnetUri, /^magnet:\?.*xt=urn%3Abtih%3A[a-f0-9]{40}/i);
  assert.equal(results[0].itemUrl, "https://archive.org/details/big-buck-bunny");
});

test("quotes search phrases and restricts discovery to public-domain licenses", async () => {
  const { fetchImpl, requestedUrls } = mockArchiveFetch();
  await searchArchivePublicDomainTorrents('Bunny "film"', fetchImpl);

  const searchQuery = requestedUrls[0].searchParams.get("q") || "";
  assert.ok(searchQuery.includes('Bunny \\"film\\"'));
  assert.match(searchQuery, /mediatype:movies/);
  assert.match(searchQuery, /publicdomain\/zero\/1\.0/);
  assert.match(searchQuery, /publicdomain\/mark\/1\.0/);
  assert.doesNotMatch(searchQuery, /licenses\/by\//);
});
