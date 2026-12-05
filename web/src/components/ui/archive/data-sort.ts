import { modelProvider, modelProvidersOf, type ModelProvider } from './model-provider.ts';
import type { ArchiveModelSortTarget, ArchiveRecord } from './data-types.ts';

function normalizeModelKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function splitModelSegments(value: string): string[] {
  return value
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean);
}

function canonicalModelText(value: string): string {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/^deep[\s._-]*seek(?=$|[\s._-]|v?\d)/, 'ds-')
      .replace(/\bds[\s._-]*(?=v\d)/g, 'ds-')
      .replace(/^hun[\s._-]*yuan(?=$|[\s._-]|\d)/, 'hy')
      .replace(/(?<=\d)\.(?=\d)/g, '\u0000')
      .replace(/[\s._]+/g, '-')
      // eslint-disable-next-line no-control-regex
      .replace(/\u0000/g, '.')
  );
}

function canonicalModelKey(value: string): string {
  return normalizeModelKey(canonicalModelText(value));
}

function tokenizeModel(value: string): string[] {
  return canonicalModelText(value).match(/[a-z]+|\d+(?:\.\d+)?/g) ?? [];
}

function hasTokenPrefix(segTokens: string[], targetTokens: string[]): boolean {
  if (segTokens.length <= targetTokens.length) return false;
  for (let i = 0; i < targetTokens.length; i++) {
    if (segTokens[i] !== targetTokens[i]) return false;
  }
  return true;
}

function containsAllTokens(segTokens: string[], targetTokens: string[]): boolean {
  if (targetTokens.length < 2) return false;
  return targetTokens.every((tok) => segTokens.includes(tok));
}

export interface ModelSortMatcher {
  exactKeys: Set<string>;
  tokenTargets: Array<{ tokens: string[]; minSingleLen: number }>;
  resolvedProvider: ModelProvider | undefined;
}

function resolveSortProvider(target: ArchiveModelSortTarget): ModelProvider | undefined {
  if (target.provider !== undefined) {
    const raw = String(target.provider).trim().toLowerCase();
    if (raw) {
      return modelProvider(raw) ?? (raw as ModelProvider);
    }
  }
  return modelProvider(target.name);
}

function addExactModelKeys(exactKeys: Set<string>, value: string) {
  const rawKey = normalizeModelKey(value);
  const canonKey = canonicalModelKey(value);
  if (rawKey) exactKeys.add(rawKey);
  if (canonKey) exactKeys.add(canonKey);
}

export function buildModelSortMatcher(target: ArchiveModelSortTarget): ModelSortMatcher {
  const exactKeys = new Set<string>();
  const tokenTargets: Array<{ tokens: string[]; minSingleLen: number }> = [];
  const seenTokenSpecs = new Set<string>();
  for (const seg of splitModelSegments(target.name)) {
    addExactModelKeys(exactKeys, seg);
    const canonKey = canonicalModelKey(seg);
    const tokens = tokenizeModel(seg);
    if (tokens.length > 0) {
      const specKey = tokens.join('\0');
      if (!seenTokenSpecs.has(specKey)) {
        seenTokenSpecs.add(specKey);
        tokenTargets.push({ tokens, minSingleLen: canonKey.length });
      }
    }
  }
  const trimmedId = target.id.trim();
  const idSegments = splitModelSegments(trimmedId);
  const resolvedProvider = resolveSortProvider(target);
  const idLooksLikeBareProvider =
    Boolean(resolvedProvider) &&
    normalizeModelKey(trimmedId) === normalizeModelKey(resolvedProvider ?? '');
  if (
    trimmedId &&
    !/^model-\d+$/i.test(trimmedId) &&
    idSegments.length === 1 &&
    !idLooksLikeBareProvider
  ) {
    addExactModelKeys(exactKeys, trimmedId);
  }
  return {
    exactKeys,
    tokenTargets,
    resolvedProvider,
  };
}

export function modelMatchTier(record: ArchiveRecord, matcher: ModelSortMatcher): 0 | 1 | 2 | 3 {
  const segments = splitModelSegments(record.en);
  for (const seg of segments) {
    const rawKey = normalizeModelKey(seg);
    const canonKey = canonicalModelKey(seg);
    if (
      (rawKey && matcher.exactKeys.has(rawKey)) ||
      (canonKey && matcher.exactKeys.has(canonKey))
    ) {
      return 0;
    }
  }
  for (const seg of segments) {
    const segTokens = tokenizeModel(seg);
    if (segTokens.length === 0) continue;
    for (const { tokens, minSingleLen } of matcher.tokenTargets) {
      if (tokens.length === 1 && minSingleLen < 3) continue;
      if (hasTokenPrefix(segTokens, tokens) || containsAllTokens(segTokens, tokens)) {
        return 1;
      }
    }
  }
  if (matcher.resolvedProvider && modelProvidersOf(record.en).includes(matcher.resolvedProvider)) {
    return 2;
  }
  return 3;
}

export interface SortScoredItem {
  record: ArchiveRecord;
  index: number;
  tier: 0 | 1 | 2 | 3;
}

function splitGroupIntoLanes<T>(items: T[], laneCount: number): T[][] {
  const result: T[][] = [];
  const base = Math.floor(items.length / laneCount);
  const extra = items.length % laneCount;
  let offset = 0;
  for (let i = 0; i < laneCount; i++) {
    const size = base + (i < extra ? 1 : 0);
    result.push(items.slice(offset, offset + size));
    offset += size;
  }
  return result;
}

export function buildSortedLanePlan(
  scored: SortScoredItem[],
  targetName: string,
  targetLaneCount: number,
): {
  orderedRecords: ArchiveRecord[];
  laneGroups: number[][];
  columnLabels: string[];
} {
  const laneCount = Math.min(Math.max(1, targetLaneCount), scored.length);
  const primary = scored.filter((item) => item.tier <= 1);
  const provider = scored.filter((item) => item.tier === 2);
  const other = scored.filter((item) => item.tier === 3);

  const nonEmpty: Array<{ label: string; items: SortScoredItem[]; lanes: number }> = [];
  if (primary.length > 0) {
    nonEmpty.push({ label: targetName, items: primary, lanes: 1 });
  }
  if (provider.length > 0) {
    nonEmpty.push({ label: '同厂商', items: provider, lanes: 1 });
  }
  if (other.length > 0) {
    nonEmpty.push({ label: '其他作品', items: other, lanes: 1 });
  }

  let allocatedGroups = nonEmpty;
  if (laneCount === 1 && allocatedGroups.length > 1) {
    allocatedGroups = [
      {
        label: allocatedGroups[0].label,
        items: allocatedGroups.flatMap((g) => g.items),
        lanes: 1,
      },
    ];
  } else if (laneCount === 2 && allocatedGroups.length === 3) {
    allocatedGroups = [
      {
        label: targetName,
        items: [...primary, ...provider],
        lanes: 1,
      },
      {
        label: '其他作品',
        items: other,
        lanes: 1,
      },
    ];
  } else if (laneCount > allocatedGroups.length) {
    let remaining = laneCount - allocatedGroups.length;
    while (remaining > 0) {
      let best: { label: string; items: SortScoredItem[]; lanes: number } | null = null;
      let bestRatio = -1;
      for (const group of allocatedGroups) {
        if (group.lanes >= group.items.length) continue;
        const ratio = group.items.length / group.lanes;
        if (ratio > bestRatio) {
          bestRatio = ratio;
          best = group;
        }
      }
      if (!best) break;
      best.lanes++;
      remaining--;
    }
  }

  const orderedRecords: ArchiveRecord[] = [];
  const laneGroups: number[][] = [];
  const columnLabels: string[] = [];
  for (const group of allocatedGroups) {
    const slices = splitGroupIntoLanes(group.items, group.lanes);
    slices.forEach((slice, sliceIndex) => {
      const start = orderedRecords.length;
      const laneIndices: number[] = [];
      for (let i = 0; i < slice.length; i++) {
        orderedRecords.push(slice[i].record);
        laneIndices.push(start + i);
      }
      laneGroups.push(laneIndices);
      columnLabels.push(group.lanes > 1 ? `${group.label} · ${sliceIndex + 1}` : group.label);
    });
  }

  return { orderedRecords, laneGroups, columnLabels };
}
