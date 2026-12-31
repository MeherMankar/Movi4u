import { isCamOrTheaterPrint } from "./sourceMetadata";

const ARCHIVE_SEARCH_URL = "https://archive.org/advancedsearch.php";
const ARCHIVE_METADATA_URL = "https://archive.org/metadata";
const PUBLIC_DOMAIN_LICENSES = new Map([
  ["https://creativecommons.org/publicdomain/zero/1.0/", "CC0 1.0"],
  ["https://creativecommons.org/publicdomain/mark/1.0/", "Public Domain Mark 1.0"],
]);
const INFO_HASH_PATTERN = /^(?:[a-f0-9]{40}|[a-z2-7]{32})$/i;

type ArchiveSearchDocument = {
  identifier?: unknown;
  title?: unknown;
  year?: unknown;
  licenseurl?: unknown;
};

export type ArchiveTorrentResult = {
  identifier: string;
  title: string;
  year: string | null;
  licenseName: string;
  licenseUrl: string;
  itemUrl: string;
  magnetUri: string;
};

export type ArchiveTorrentSearchResult = {
  torrents: ArchiveTorrentResult[];
  unavailableCount: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function fetchJson(url: URL, fetchImpl: typeof fetch): Promise<unknown> {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error(`Internet Archive returned HTTP ${response.status}.`);
  return response.json();
}

function searchUrl(query: string): URL {
  const phrase = query.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const licenses = [...PUBLIC_DOMAIN_LICENSES.keys()]
    .map((license) => `licenseurl:"${license}"`)
    .join(" OR ");
  const url = new URL(ARCHIVE_SEARCH_URL);
  url.searchParams.set("q", `title:"${phrase}" AND mediatype:movies AND (${licenses})`);
  for (const field of ["identifier", "title", "year", "licenseurl"]) {
    url.searchParams.append("fl[]", field);
  }
  url.searchParams.set("rows", "8");
  url.searchParams.set("page", "1");
  url.searchParams.set("output", "json");
  return url;
}

async function resolveArchiveTorrent(
  document: ArchiveSearchDocument,
  fetchImpl: typeof fetch,
): Promise<ArchiveTorrentResult | null> {
  const identifier = typeof document.identifier === "string" ? document.identifier : "";
  if (!/^[a-zA-Z0-9._-]{1,120}$/.test(identifier)) return null;

  const searchLicense = typeof document.licenseurl === "string" ? document.licenseurl : "";
  const searchLicenseName = PUBLIC_DOMAIN_LICENSES.get(searchLicense);
  if (!searchLicenseName) return null;

  const metadataUrl = new URL(`${ARCHIVE_METADATA_URL}/${encodeURIComponent(identifier)}`);
  const rawMetadata = await fetchJson(metadataUrl, fetchImpl);
  if (!isRecord(rawMetadata)) return null;
  const item = rawMetadata.metadata;
  if (!isRecord(item)) return null;
  if (
    item?.identifier !== identifier ||
    item.mediatype !== "movies" ||
    item.licenseurl !== searchLicense
  ) return null;

  const title = typeof item.title === "string" ? item.title.trim() : "";
  if (!title || isCamOrTheaterPrint(title)) return null;

  const torrentFiles = Array.isArray(rawMetadata.files)
    ? rawMetadata.files.filter(isRecord)
    : [];
  const torrent = torrentFiles.find((file) => file.name === `${identifier}_archive.torrent`);
  const infoHash = typeof torrent?.btih === "string" ? torrent.btih : "";
  const hasPlayableVideo = torrentFiles.some((file) =>
    typeof file.name === "string" && /\.(?:mp4|mkv|avi|mov|webm)$/i.test(file.name)
  );
  if (!INFO_HASH_PATTERN.test(infoHash) || !hasPlayableVideo) return null;

  const licenseUrl = searchLicense;
  const yearValue = item.year ?? document.year;
  const year = typeof yearValue === "string" || typeof yearValue === "number"
    ? String(yearValue)
    : null;
  const magnet = new URLSearchParams({ xt: `urn:btih:${infoHash}`, dn: title });

  return {
    identifier,
    title,
    year,
    licenseName: searchLicenseName,
    licenseUrl,
    itemUrl: `https://archive.org/details/${encodeURIComponent(identifier)}`,
    magnetUri: `magnet:?${magnet.toString()}`,
  };
}

export async function searchArchivePublicDomainTorrents(
  query: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ArchiveTorrentSearchResult> {
  const rawSearch = await fetchJson(searchUrl(query), fetchImpl);
  if (!isRecord(rawSearch) || !isRecord(rawSearch.response) || !Array.isArray(rawSearch.response.docs)) {
    throw new Error("Internet Archive returned an invalid search response.");
  }

  const settledResults = await Promise.allSettled(
    rawSearch.response.docs.slice(0, 8).map((document) =>
      resolveArchiveTorrent(isRecord(document) ? document : {}, fetchImpl)
    ),
  );
  const unavailableCount = settledResults.filter((result) => result.status === "rejected").length;
  const torrents = settledResults.flatMap((result) =>
    result.status === "fulfilled" && result.value ? [result.value] : []
  );
  if (settledResults.length > 0 && unavailableCount === settledResults.length) {
    throw new Error("Internet Archive item metadata could not be checked.");
  }
  return { torrents, unavailableCount };
}
