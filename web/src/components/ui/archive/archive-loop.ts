import { defaultArchiveStore, type ArchiveDataSource } from './data';

export type ArchiveCell = { lane: number; row: number };
export type ArchiveNavigation = { axis: 'row' | 'lane'; direction: number } | { cell: ArchiveCell };

export const LOOP_COLUMNS = 9;
export const LOOP_ROWS = 32;
export const COLUMN_SPACING = 5.1;
export const ROW_SPACING = 0.28;
/** Conservative local AABB offsets around a cassette cell (includes lean & wave). */
export const CARD_BOUNDS = {
  halfX: 2.8,
  minY: -0.3,
  maxY: 4.1,
  halfZ: 1.2,
} as const;
const POOL_LANES = [0, 1, 2, 3, 4, -2, -1, 5, 6];

export function wrap(value: number, count: number) {
  return ((value % count) + count) % count;
}

// Choose an occurrence of an item in an unbounded sequence. Directional moves
// use adjacent cells instead, so the last-to-first transition never reverses.
export function nearestOccurrence(value: number, center: number, period: number) {
  return value + Math.floor((center - value + period / 2) / period) * period;
}

export function fileAtCell(
  { lane, row }: ArchiveCell,
  rowOrigin = 0,
  data: ArchiveDataSource = defaultArchiveStore,
) {
  const files = data.columnFiles(wrap(lane, data.archiveColumns.length));
  return files[wrap(row - 12 + wrap(rowOrigin, files.length), files.length)];
}

export function selectionCell(
  index: number,
  current: ArchiveCell,
  navigation?: ArchiveNavigation,
  rowOrigin = 0,
  data: ArchiveDataSource = defaultArchiveStore,
): ArchiveCell {
  if (navigation && 'cell' in navigation) return { ...navigation.cell };
  const next = data.fileLocation(index);
  const period = data.columnFiles(next.lane).length;
  const row = nearestOccurrence(next.row - wrap(rowOrigin, period), current.row, period);
  if (navigation?.axis === 'row') {
    return { lane: current.lane, row: current.row + navigation.direction };
  }
  return {
    lane:
      navigation?.axis === 'lane'
        ? current.lane + navigation.direction
        : nearestOccurrence(next.lane, current.lane, data.archiveColumns.length),
    row,
  };
}

// Preserve the reference animation's original first 160 instances. The four
// extra columns form a hidden margin on either side during interactive use.
export function poolCell(index: number): ArchiveCell {
  return {
    lane: POOL_LANES[Math.floor(index / LOOP_ROWS)],
    row: index % LOOP_ROWS,
  };
}

export function visibleCell(index: number, center: ArchiveCell): ArchiveCell {
  return {
    lane: nearestOccurrence(POOL_LANES[Math.floor(index / LOOP_ROWS)], center.lane, LOOP_COLUMNS),
    row: nearestOccurrence(index % LOOP_ROWS, center.row, LOOP_ROWS),
  };
}

export function cellKey(cell: ArchiveCell) {
  return `${cell.lane}:${cell.row}`;
}

export function sameCell(a: ArchiveCell, b: ArchiveCell) {
  return a.lane === b.lane && a.row === b.row;
}
