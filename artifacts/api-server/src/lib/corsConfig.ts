export function parseCorsOrigins(value: string | undefined) {
  if (!value?.trim()) return [];
  return [...new Set(value.split(",").map((origin) => origin.trim()).filter(Boolean).map((origin) => {
    try {
      const url = new URL(origin);
      return url.origin;
    } catch {
      return origin;
    }
  }))];
}

export function isCorsOriginAllowed(origin: string | undefined, allowedOrigins: string[], allowNoOrigin = true) {
  if (!origin) return allowNoOrigin;
  return allowedOrigins.length === 0 ? allowNoOrigin : allowedOrigins.includes(origin);
}
