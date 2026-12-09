/**
 * Worker-side port of the pure helpers in `src/lib/server/securityUtils.ts` and
 * `src/lib/server/contentSecurityPolicy.ts`.
 *
 * Differences from the Express originals (all deliberate, all documented):
 * - `node:crypto` / `node:net` do not exist in Workers: SHA-256 uses WebCrypto
 *   (`crypto.subtle`, so the hash helpers are async) and IP-literal detection uses
 *   regexes instead of `net.isIP`.
 * - Nothing here reads `process.env` or the filesystem.
 */
import type { Offer } from "../../src/types/resource.ts";

export const SHORTENER_HOSTS = new Set([
  "bit.ly",
  "www.bit.ly",
  "t.co",
  "www.t.co",
  "tinyurl.com",
  "www.tinyurl.com",
  "goo.gl",
  "ow.ly",
  "is.gd",
  "buff.ly",
  "rebrand.ly",
  "cutt.ly",
  "shorturl.at",
  "rb.gy",
  "tiny.cc",
  "bitly.com",
  "bl.ink",
  "lnkd.in",
  "s.id",
  "v.gd",
]);

export const ALLOWLISTED_PUNYCODE_HOSTS = new Set([
  "xn--shknhintanyt-gcb8w.org",
  "www.xn--shknhintanyt-gcb8w.org",
  "xn--80aesfpebagmfblc0a.xn--p1ai",
  "xn--d1acpjx3f.xn--p1ai",
]);

export const ALLOWLISTED_SHORTENER_DOC_URLS = new Set([
  "https://cutt.ly/api-documentation/cuttly-links-api",
  "https://tinyurl.com/app/dev",
]);

const CONTROL_CHARS_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const BIDI_AND_ZERO_WIDTH_REGEX = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

export function stripControlChars(input: string): string {
  return input
    .replace(CONTROL_CHARS_REGEX, "")
    .replace(BIDI_AND_ZERO_WIDTH_REGEX, "");
}

const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export function isIpLiteralOrPrivateHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!clean) return true;

  if (
    clean === "localhost" ||
    clean.endsWith(".localhost") ||
    clean.endsWith(".local") ||
    clean.endsWith(".internal") ||
    clean.endsWith(".home.arpa") ||
    clean.endsWith(".arpa") ||
    clean.endsWith(".lan")
  ) {
    return true;
  }

  // IPv4 / IPv6 literal (net.isIP equivalent, regex-based in Workers).
  if (IPV4_RE.test(clean) || clean.includes(":")) return true;

  // Octal/hex/decimal integer IPv4 encodings (e.g. 2130706433 or 0x7f000001 or 127.1)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(clean)) return true;
  if (/^\d+(?:\.\d+){1,3}$/.test(clean)) return true;

  // Must have at least one dot and a valid alphabetic TLD
  const parts = clean.split(".");
  if (parts.length < 2) return true;
  const tld = parts[parts.length - 1];
  if (!tld || tld.length < 2 || /^\d+$/.test(tld)) return true;

  return false;
}

export function isSafeExternalHttpsUrl(
  rawUrl: string | null | undefined,
  options: { allowPunycode?: boolean; maxLength?: number } = {},
): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  const maxLength = options.maxLength ?? 2048;
  if (rawUrl.length > maxLength) return false;
  if (/[\s\u0000-\u001F\u007F]/.test(rawUrl)) return false;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:") return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  if (parsed.port !== "" && parsed.port !== "443") return false;

  const host = parsed.hostname.toLowerCase();
  if (isIpLiteralOrPrivateHost(host)) return false;
  if (
    SHORTENER_HOSTS.has(host) &&
    !ALLOWLISTED_SHORTENER_DOC_URLS.has(parsed.toString())
  ) {
    return false;
  }

  if (
    !options.allowPunycode &&
    host.includes("xn--") &&
    !ALLOWLISTED_PUNYCODE_HOSTS.has(host)
  ) {
    return false;
  }

  return true;
}

export function getRegistrableDomainHint(hostname: string): string {
  const clean = hostname.toLowerCase().replace(/^www\./, "");
  const parts = clean.split(".");
  if (parts.length <= 2) return clean;
  return parts.slice(-2).join(".");
}

/**
 * Same allowlist rule as Express `isSafeRedirectDestination`: the destination must
 * be an HTTPS URL whose host (or registrable domain) appears among the offer's own
 * official / signup / docs / pricing links or evidence sources.
 */
export function isSafeRedirectDestination(
  destinationUrl: string | null | undefined,
  offer: Offer,
): boolean {
  if (!isSafeExternalHttpsUrl(destinationUrl)) return false;

  let destHost: string;
  try {
    destHost = new URL(destinationUrl!).hostname.toLowerCase();
  } catch {
    return false;
  }

  const allowedHosts = new Set<string>();
  const candidateUrls = [
    offer.links.official,
    offer.links.signup,
    offer.links.documentation,
    offer.links.pricing,
    ...offer.evidence.sources.map((s) => s.url),
  ].filter(Boolean) as string[];

  for (const candidate of candidateUrls) {
    try {
      const h = new URL(candidate).hostname.toLowerCase();
      allowedHosts.add(h);
      allowedHosts.add(getRegistrableDomainHint(h));
    } catch {
      // Ignore malformed candidate
    }
  }

  return (
    allowedHosts.has(destHost) ||
    allowedHosts.has(getRegistrableDomainHint(destHost))
  );
}

export function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function safeJsonLdSerialize(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** Mirrors Express `hasPollutedQuery` on the raw query string. */
export function hasPollutedQuery(rawSearch: string): boolean {
  if (!rawSearch) return false;
  if (/\[|\]|%5b|%5d|__proto__|constructor|prototype/i.test(rawSearch)) {
    return true;
  }
  const seenKeys = new Set<string>();
  for (const pair of rawSearch.split("&")) {
    if (!pair) continue;
    const eqIdx = pair.indexOf("=");
    const key = decodeURIComponent(eqIdx === -1 ? pair : pair.slice(0, eqIdx));
    if (seenKeys.has(key)) return true;
    seenKeys.add(key);
  }
  return false;
}

async function sha256Base64(content: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(content),
  );
  const bytes = new Uint8Array(digest);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return `'sha256-${btoa(binary)}'`;
}

export interface InlineCspHashes {
  scriptHashes: string[];
  styleHashes: string[];
}

const INLINE_SCRIPT_RE =
  /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
const INLINE_STYLE_RE = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;

/** WebCrypto version of Express `extractInlineCspHashes`. */
export async function extractInlineCspHashes(
  html: string,
): Promise<InlineCspHashes> {
  const scriptHashes = new Set<string>();
  const styleHashes = new Set<string>();

  for (const match of html.matchAll(INLINE_SCRIPT_RE)) {
    if (match[1].length > 0) scriptHashes.add(await sha256Base64(match[1]));
  }
  for (const match of html.matchAll(INLINE_STYLE_RE)) {
    if (match[1].length > 0) styleHashes.add(await sha256Base64(match[1]));
  }

  return { scriptHashes: [...scriptHashes], styleHashes: [...styleHashes] };
}

export interface ContentSecurityPolicyOptions {
  denyFraming?: boolean;
  scriptHashes?: string[];
  styleHashes?: string[];
}

/** Same directives as Express `buildContentSecurityPolicy` (production). */
export function buildContentSecurityPolicy(
  options: ContentSecurityPolicyOptions = {},
): string {
  const scriptSrc = ["'self'", ...(options.scriptHashes ?? [])];
  const styleSrc = ["'self'", ...(options.styleHashes ?? [])];
  const frameAncestors = options.denyFraming
    ? "'none'"
    : "'self' https://aistudio.google.com";

  const directives = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    `style-src ${styleSrc.join(" ")}`,
    // React sets layout values through the style attribute; CSP3 keeps that working
    // without re-enabling unsafe inline <style> blocks.
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    `frame-ancestors ${frameAncestors}`,
    "upgrade-insecure-requests",
  ];

  return directives.join(";");
}
