const INFO_HASH_PATTERN = /^urn:btih:(?:[a-f0-9]{40}|[a-z2-7]{32})$/i;

export function isValidWebTorrentMagnet(value: string): boolean {
  if (value.length > 4096) return false;

  try {
    const magnet = new URL(value);
    return magnet.protocol === "magnet:" &&
      magnet.searchParams.getAll("xt").some((topic) => INFO_HASH_PATTERN.test(topic));
  } catch {
    return false;
  }
}
