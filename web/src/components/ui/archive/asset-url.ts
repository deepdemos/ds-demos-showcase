const ARCHIVE_SEGMENT = 'archive';
const ABSOLUTE_BASE = /^[a-z][a-z\d+.-]*:\/\//i;

function decodePathSeparators(value: string): string {
  let decoded = value;
  for (let pass = 0; pass < 4; pass += 1) {
    const next = decoded.replace(/%2e/gi, '.').replace(/%2f/gi, '/').replace(/%5c/gi, '\\');
    if (next === decoded) break;
    decoded = next;
  }
  return decoded;
}

function normalizeSegments(value: string): string[] {
  return decodePathSeparators(value)
    .replaceAll('\\', '/')
    .split('/')
    .reduce<string[]>((segments, segment) => {
      if (!segment || segment === '.') return segments;
      if (segment === '..') {
        segments.pop();
        return segments;
      }
      segments.push(segment);
      return segments;
    }, []);
}

function joinSegments(segments: readonly string[]): string {
  return segments.length > 0 ? `/${segments.join('/')}/` : '/';
}

function normalizeBase(base: string): string {
  const trimmed = base.trim();
  if (!ABSOLUTE_BASE.test(trimmed)) return joinSegments(normalizeSegments(trimmed));

  const parsed = new URL(trimmed);
  return `${parsed.origin}${joinSegments(normalizeSegments(parsed.pathname))}`;
}

export function resolveArchiveAssetUrl(path: string, base: string): string {
  const suffixIndex = path.search(/[?#]/);
  const pathname = suffixIndex === -1 ? path : path.slice(0, suffixIndex);
  const suffix = suffixIndex === -1 ? '' : path.slice(suffixIndex);
  const segments = normalizeSegments(pathname);
  if (segments[0] === ARCHIVE_SEGMENT) segments.shift();

  const archivePath = segments.length
    ? [ARCHIVE_SEGMENT, ...segments].join('/')
    : `${ARCHIVE_SEGMENT}/`;
  return `${normalizeBase(base)}${archivePath}${suffix}`;
}

export const assetUrl = (path: string) => resolveArchiveAssetUrl(path, import.meta.env.BASE_URL);
