// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const SCHEME_PREFIX = /^[a-zA-Z][a-zA-Z\d+.-]*:/;
const SAFE_COVER_SCHEME = /^(https?:|data:image\/|blob:)/i;
const PROTOCOL_RELATIVE = /^[\\/]{2}/;

/** Return a normalized http(s) URL, or an empty string for invalid/disallowed schemes. */
export function sanitizeHttpUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || CONTROL_CHARS.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

/** True when a URL uses the http: or https: protocol. */
export function isHttpUrl(url: string): boolean {
  return /^https?:/i.test(url);
}

/**
 * Sanitize a cover image reference.
 * Allows relative paths (excluding protocol-relative `//`), root-relative paths,
 * and `http:`, `https:`, `data:image/`, or `blob:` URLs.
 */
export function sanitizeCoverUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || CONTROL_CHARS.test(trimmed)) return undefined;
  if (PROTOCOL_RELATIVE.test(trimmed)) return undefined;
  if (SCHEME_PREFIX.test(trimmed)) {
    return SAFE_COVER_SCHEME.test(trimmed) ? trimmed : undefined;
  }
  return trimmed;
}

/** True when a cover URL should be used as-is rather than prefixed with base assetUrl(). */
export function isDirectCoverUrl(url: string): boolean {
  return SAFE_COVER_SCHEME.test(url) || url.startsWith('/');
}

/** True when a `?data=` / fetch URL is same-origin relative or http(s). */
export function isAllowedDataUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || CONTROL_CHARS.test(trimmed)) return false;
  if (SCHEME_PREFIX.test(trimmed)) {
    return sanitizeHttpUrl(trimmed).length > 0;
  }
  try {
    const base = 'https://archive.invalid';
    return !PROTOCOL_RELATIVE.test(trimmed) && new URL(trimmed, base).origin === base;
  } catch {
    return false;
  }
}
