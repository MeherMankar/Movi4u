import { BypassLink, BypassResponse } from "../bypassClient";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";
const SCRAPE_TIMEOUT_MS = 15_000;
const MAX_PAGE_LENGTH = 1_000_000;
const HOWBLOGS_HOST = "howblogs.xyz";
const PROVIDER_HOST_LABELS = new Set([
  "drivehub",
  "hubcloud",
  "multicloudlinks",
  "drivenext",
  "gdflix",
]);

function isHowBlogsHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === HOWBLOGS_HOST || host.endsWith(`.${HOWBLOGS_HOST}`);
}

function providerUrl(rawHref: string): string | null {
  const href = rawHref
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, "\"")
    .replace(/&#(?:39|x27);/gi, "'")
    .replace(/&#(?:10|13|x0*a|x0*d);?/gi, "")
    .replace(/[\u0000-\u0020\u007f]/g, "");

  try {
    const url = new URL(href);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const labels = url.hostname.toLowerCase().replace(/\.$/, "").split(".");
    if (labels.length < 2 || !PROVIDER_HOST_LABELS.has(labels[labels.length - 2])) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

export async function scrapeHowBlogs(rawUrl: string): Promise<BypassResponse> {
  let current: URL;
  try {
    current = new URL(rawUrl);
    if (
      current.protocol !== "https:" ||
      current.username ||
      current.password ||
      !isHowBlogsHost(current.hostname)
    ) {
      throw new Error("URL is not a public HowBlogs link");
    }
  } catch (error) {
    return {
      success: false,
      error: `howblogs: ${(error as Error).message}`,
      errorCode: "howblogs_error",
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new Error("HowBlogs request timed out.")),
    SCRAPE_TIMEOUT_MS,
  );
  if (typeof timeout.unref === "function") timeout.unref();

  let html: string | null = null;
  try {
    for (let redirects = 0; redirects <= 3; redirects += 1) {
      const response = await fetch(current, {
        redirect: "manual",
        headers: {
          "User-Agent": UA,
          "Accept": "text/html,application/xhtml+xml",
        },
        signal: controller.signal,
      });

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        if (!location || redirects === 3) {
          throw new Error("redirect limit reached");
        }
        const next = new URL(location, current);
        if (
          next.protocol !== "https:" ||
          next.username ||
          next.password ||
          !isHowBlogsHost(next.hostname)
        ) {
          throw new Error("redirect left HowBlogs");
        }
        current = next;
        continue;
      }

      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const contentType = response.headers.get("content-type") ?? "";
      if (contentType && !/text\/html|application\/xhtml\+xml/i.test(contentType)) {
        throw new Error("response was not an HTML page");
      }
      html = await response.text();
      if (html.length > MAX_PAGE_LENGTH) throw new Error("page exceeded the size limit");
      break;
    }
  } catch (error) {
    return {
      success: false,
      error: `howblogs: ${(error as Error).message}`,
      errorCode: "howblogs_error",
    };
  } finally {
    clearTimeout(timeout);
  }

  if (html === null) {
    return { success: false, error: "howblogs: no page content", errorCode: "howblogs_error" };
  }

  const links: BypassLink[] = [];
  const seen = new Set<string>();
  const anchorPattern = /<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorPattern.exec(html)) !== null) {
    const linkUrl = providerUrl(match[1]);
    if (!linkUrl || seen.has(linkUrl)) continue;
    seen.add(linkUrl);
    const name = match[2].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    links.push({ url: linkUrl, name: name || undefined });
  }

  if (links.length === 0) {
    return {
      success: false,
      error: "howblogs: no public provider links found; page may require a password or human verification",
      errorCode: "howblogs_error",
    };
  }

  return { success: true, service: "howblogs", links, executionTime: "" };
}
