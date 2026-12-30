/**
 * Normalize provider MIME types and infer a video type from stored metadata
 * when providers return a generic binary type.
 */
export function normalizeMimeType(
  mime: string | null | undefined,
  container: unknown,
  filename: unknown,
): string {
  const contentType = typeof mime === "string" ? mime.split(";")[0].trim().toLowerCase() : "";
  if (contentType === "video/mkv" || contentType === "video/matroska") return "video/x-matroska";
  if (contentType && contentType !== "application/octet-stream" && contentType !== "binary/octet-stream") {
    return contentType;
  }

  const normalizedContainer = typeof container === "string" ? container.toLowerCase() : "";
  if (normalizedContainer === "mkv" || normalizedContainer === "matroska") return "video/x-matroska";
  if (normalizedContainer === "mp4") return "video/mp4";
  if (normalizedContainer === "webm") return "video/webm";
  if (normalizedContainer === "avi") return "video/x-msvideo";
  if (normalizedContainer === "mov") return "video/quicktime";

  const normalizedFilename = typeof filename === "string" ? filename.toLowerCase() : "";
  if (normalizedFilename.endsWith(".mkv")) return "video/x-matroska";
  if (normalizedFilename.endsWith(".mp4")) return "video/mp4";
  if (normalizedFilename.endsWith(".webm")) return "video/webm";
  if (normalizedFilename.endsWith(".avi")) return "video/x-msvideo";
  if (normalizedFilename.endsWith(".mov")) return "video/quicktime";

  return "video/x-matroska";
}
