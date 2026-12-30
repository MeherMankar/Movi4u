import { BypassLink, BypassResponse } from "../bypassClient";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";
const SCRAPE_TIMEOUT_MS = 20_000;

const HUBCLOUD_REDIRECT_ALIASES = new Set(["hubcloud.art", "hubcloud.lol", "hubcloud.bar"]);

const EXCLUDED_HOSTS = new Set([
  "gamerxyt.com", "tinyurl.com", "t.me",
  "snvhost.com", "one.one.one.one", "hdhub4u.ms", "www.google.com",
]);

function labelFromHost(href: string): string {
  try {
    const host = new URL(href).hostname.toLowerCase();
    if (host.includes("pongala") || host.includes("lenin.buzz")) return "FSLv2 Server";
    if (host.includes("r2.cloudflarestorage.com")) return "FSL Server";
    if (host.includes("storage.googleapis.com") || host.includes("googleusercontent.com")) return "10Gbps Server";
    if (host.includes("pixeldrain")) return "Pixeldrain";
    if (host.includes("fuckingfast.net")) return "Buzz Server";
    if (host.includes("gpdl")) return "Gpdl Server";
    if (host.includes("hbplay")) return "Hbplay Server";
    if (host.includes("instant.busycdn")) return "Instant DL";
    if (host.includes("ddl2.")) return "ZipDisk Server";
    return host.replace(/^www\./, "").split(".")[0]!.replace(/^\w/, (c) => c.toUpperCase()) + " Server";
  } catch {
    return "Server";
  }
}

function pageTitle(html: string): string | undefined {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!match) return undefined;
  return match[1]
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .trim() || undefined;
}

function isMediaFileName(value: string | undefined): value is string {
  return Boolean(value && /\.(?:mkv|mp4|avi|mov|wmv|flv|webm|ts)(?:$|[?#])/i.test(value));
}

export async function scrapeHubcloud(url: string): Promise<BypassResponse> {
  // Rewrite known alias hostnames to hubcloud.ist
  let requestUrl = url;
  try {
    const parsed = new URL(url);
    const sourceHost = parsed.hostname.toLowerCase();
    if (HUBCLOUD_REDIRECT_ALIASES.has(sourceHost)) {
      parsed.hostname = "hubcloud.ist";
      requestUrl = parsed.toString();
    }
  } catch {
    return { success: false, error: "hubcloud: invalid URL", errorCode: "hubcloud_error" };
  }

  const ownController = new AbortController();
  const ownTimer = setTimeout(() => ownController.abort(new Error("hubcloud request timed out.")), SCRAPE_TIMEOUT_MS);
  if (typeof ownTimer.unref === "function") ownTimer.unref();

  let step1Html: string;
  try {
    const res1 = await fetch(requestUrl, {
      redirect: "follow",
      headers: {
        "User-Agent": UA,
        "Referer": "https://hubcloud.ist/",
        "Accept": "text/html,application/xhtml+xml,*/*",
      },
      signal: ownController.signal,
    });
    if (!res1.ok) {
      return { success: false, error: `hubcloud: step 1 HTTP ${res1.status}`, errorCode: "hubcloud_error" };
    }
    step1Html = await res1.text();
  } catch (err) {
    clearTimeout(ownTimer);
    return { success: false, error: `hubcloud: step 1 failed — ${(err as Error).message}`, errorCode: "hubcloud_error" };
  }

  // Extract gamerxyt URL via regex
  const urlRe = /(?:var\s+url|["']url["'])\s*[:=]\s*["'](https?:\/\/[^"']+\/hubcloud\.php[^"']*)["']/i;
  let ajaxUrl: string | undefined;
  const urlMatch = urlRe.exec(step1Html);
  if (urlMatch) {
    ajaxUrl = urlMatch[1];
  } else {
    // Fallback: <a id="download" href="...">
    const dlMatch = /<a\b[^>]*\bid=["']download["'][^>]*\bhref=["']([^"']+)["']/i.exec(step1Html)
      ?? /<a\b[^>]*\bhref=["']([^"']+)["'][^>]*\bid=["']download["']/i.exec(step1Html);
    if (dlMatch) {
      ajaxUrl = dlMatch[1];
    }
  }

  if (!ajaxUrl) {
    clearTimeout(ownTimer);
    return { success: false, error: "hubcloud: could not find download URL", errorCode: "hubcloud_error" };
  }

  let step2Html: string;
  try {
    const res2 = await fetch(ajaxUrl, {
      redirect: "follow",
      headers: {
        "User-Agent": UA,
        "Referer": "https://hubcloud.ist/",
        "Accept": "text/html,application/xhtml+xml,*/*",
      },
      signal: ownController.signal,
    });
    if (!res2.ok) {
      return { success: false, error: `hubcloud: step 2 HTTP ${res2.status}`, errorCode: "hubcloud_error" };
    }
    step2Html = await res2.text();
  } catch (err) {
    return { success: false, error: `hubcloud: step 2 failed — ${(err as Error).message}`, errorCode: "hubcloud_error" };
  } finally {
    clearTimeout(ownTimer);
  }

  // Check for expired token
  const sizeMatch = /<[^>]+\bid=["']size["'][^>]*>([\s\S]*?)<\//i.exec(step2Html);
  const sizeText = sizeMatch ? sizeMatch[1].replace(/<[^>]*>/g, "").trim() : undefined;
  if (sizeText === "NAN" || sizeText === "NAN ") {
    return { success: false, error: "hubcloud: token expired", errorCode: "hubcloud_token_expired" };
  }

  const initialPageTitle = pageTitle(step1Html);
  const fileName = isMediaFileName(initialPageTitle)
    ? initialPageTitle
    : pageTitle(step2Html) ?? initialPageTitle;

  const links: BypassLink[] = [];
  const seen = new Set<string>();
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;

  while ((m = aRe.exec(step2Html)) !== null) {
    const attrs = m[1];
    const inner = m[2];

    const hrefM = /\bhref=["']([^"']+)["']/i.exec(attrs);
    if (!hrefM) continue;
    const href = hrefM[1].replace(/&amp;/gi, "&").trim();
    if (!href.startsWith("https://")) continue;

    let host: string;
    try {
      host = new URL(href).hostname.toLowerCase();
    } catch { continue; }

    if (EXCLUDED_HOSTS.has(host)) continue;
    // Skip if hostname contains "hubcloud"
    if (host.split(".").includes("hubcloud")) continue;

    const anchorText = inner.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    // Skip watch/online/stream/telegram buttons
    if (/\b(?:watch|online|stream|telegram)\b/i.test(anchorText)) continue;

    if (seen.has(href)) continue;
    seen.add(href);

    // Derive label from anchor text if it contains "Download" and has [...]
    let label: string;
    if (anchorText.includes("Download")) {
      const bracketM = /\[(.+?)\]/.exec(anchorText);
      if (bracketM) {
        const raw = bracketM[1].trim();
        const lower = raw.toLowerCase();
        if (lower.includes("pixel")) label = "Pixeldrain";
        else if (lower.includes("fsl") || href.includes("r2.cloud")) label = "FSL Server";
        else if (lower.includes("10gbps") || lower.includes("gpdl")) label = "10Gbps Server";
        else if (lower.includes("buzz")) label = "Buzz Server";
        else label = raw;
      } else {
        label = labelFromHost(href);
      }
    } else {
      label = labelFromHost(href);
    }

    links.push({ url: href, name: label, fileName });
  }

  if (links.length === 0) {
    return { success: false, error: "hubcloud: no download links found", errorCode: "hubcloud_error" };
  }

  return {
    success: true,
    service: "hubcloud",
    fileName,
    fileSize: sizeText ?? undefined,
    links,
    executionTime: "",
  };
}
