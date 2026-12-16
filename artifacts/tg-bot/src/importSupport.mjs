const VIDEO_EXTENSIONS = new Set([
  "3g2", "3gp", "asf", "avi", "f4v", "flv", "m2ts", "m4v", "mkv",
  "mov", "mp4", "mpeg", "mpg", "mts", "ogv", "ts", "vob", "webm", "wmv",
]);

const MIME_EXTENSIONS = new Map([
  ["video/3gpp2", "3g2"],
  ["video/3gpp", "3gp"],
  ["video/mpeg", "mpeg"],
  ["video/mp2t", "ts"],
  ["video/mp4", "mp4"],
  ["video/ogg", "ogv"],
  ["video/quicktime", "mov"],
  ["video/webm", "webm"],
  ["video/x-flv", "flv"],
  ["video/x-m4v", "m4v"],
  ["video/x-matroska", "mkv"],
  ["video/x-ms-asf", "asf"],
  ["video/x-msvideo", "avi"],
  ["video/x-ms-wmv", "wmv"],
]);

export function parsePrivateMessageLink(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Provide a Telegram channel post link.");
  }

  if (!["t.me", "telegram.me"].includes(url.hostname.toLowerCase())) {
    throw new Error("Only t.me/c/<channel>/<message> private-channel links are supported.");
  }

  const match = url.pathname.match(/^\/c\/(\d+)\/(\d+)\/?$/);
  if (!match) {
    throw new Error("Use a private-channel post link in the form https://t.me/c/<channel>/<message>.");
  }

  const channelId = Number(match[1]);
  const messageId = Number(match[2]);
  if (!Number.isSafeInteger(channelId) || !Number.isSafeInteger(messageId) || channelId <= 0 || messageId <= 0) {
    throw new Error("The channel or message ID in that link is invalid.");
  }

  return { channelId, messageId };
}

export function videoExtensionFor(document) {
  const isVideo = String(document?.mimeType ?? "").toLowerCase().startsWith("video/") ||
    document?.attributes?.some((attribute) => attribute.className === "DocumentAttributeVideo");
  if (!isVideo) return null;

  const filenameAttribute = document?.attributes?.find(
    (attribute) => attribute.className === "DocumentAttributeFilename",
  );
  const name = filenameAttribute?.fileName ?? "";
  const filenameExtension = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  if (VIDEO_EXTENSIONS.has(filenameExtension)) return filenameExtension;

  const mimeType = String(document?.mimeType ?? "").toLowerCase();
  return MIME_EXTENSIONS.get(mimeType) ?? null;
}
