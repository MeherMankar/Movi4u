const VIDEO_EXTENSIONS = new Set(["3gp", "avi", "m4v", "mkv", "mov", "mp4", "webm"]);

const MIME_EXTENSIONS = new Map([
  ["video/3gpp", "3gp"],
  ["video/mp4", "mp4"],
  ["video/quicktime", "mov"],
  ["video/webm", "webm"],
  ["video/x-matroska", "mkv"],
  ["video/x-msvideo", "avi"],
  ["video/x-m4v", "m4v"],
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
