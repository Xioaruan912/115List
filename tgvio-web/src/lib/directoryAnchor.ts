type Identity = { name: string; is_dir: boolean };
type AnchorRow = { items: readonly Identity[]; size: number };

export interface DirectoryAnchor {
  top: number;
  item?: Identity & { offset: number };
}

function itemKey({ name, is_dir }: Identity): string {
  return (is_dir ? "d:" : "f:") + name;
}

/** Geometry is independent of the virtual window: an anchor can be off screen in the new layout. */
export function makeAnchorLayout(rows: readonly AnchorRow[], rowHeight: number) {
  let start = 0;
  const positions = new Map<string, { start: number; size: number }>();
  const line = rows.map(row => {
    const position = { start, size: row.size };
    for (const item of row.items) positions.set(itemKey(item), position);
    start += row.size;
    return { ...position, first: row.items[0] };
  });
  return { line, positions, rowHeight };
}

type Layout = ReturnType<typeof makeAnchorLayout>;

export function captureDirectoryAnchor(layout: Layout, listTop: number, top: number, header: number, viewport: number): DirectoryAnchor {
  const anchorTop = top + header - listTop;
  if (top <= 0 || viewport <= header || !layout.line.length) return { top };
  // Do not replace a position in the heading/banner with a row.
  if (anchorTop < 0) return { top };
  const contentBottom = top + viewport - listTop;
  const { line, rowHeight } = layout;
  let lo = 0, hi = line.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (line[mid].start < anchorTop) lo = mid + 1;
    else hi = mid;
  }
  const firstFull = line[lo];
  const partial = line[lo - 1];
  const visible = firstFull && firstFull.start < contentBottom ? firstFull
    : partial && partial.start + rowHeight > anchorTop ? partial : undefined;
  return visible?.first ? { top, item: { name: visible.first.name, is_dir: visible.first.is_dir, offset: visible.start - anchorTop } } : { top };
}

export function resolveDirectoryAnchor(saved: DirectoryAnchor, layout: Layout, listTop: number, header: number, maxTop: number, viewport = Infinity): number {
  const row = saved.item && layout.positions.get(itemKey(saved.item));
  let top = saved.top;
  if (row && saved.item) {
    // If rows became much shorter, keep the anchor the first meaningful row
    // rather than leaving it out of sight (or several rows below the header).
    const kept = saved.item.offset <= -layout.rowHeight ? 0
      : Math.min(saved.item.offset, row.size - 1, Math.max(0, viewport - header - 1));
    top = listTop + row.start - header - kept;
  }
  return Math.max(0, Math.min(maxTop, top));
}

export function makeDirectoryAnchorStore<T = DirectoryAnchor>(limit: number) {
  const snapshots = new Map<string, T>();
  return {
    get(key: string): T | undefined {
      const value = snapshots.get(key);
      if (value !== undefined) {
        snapshots.delete(key);
        snapshots.set(key, value);
      }
      return value;
    },
    set(key: string, value: T): void {
      snapshots.delete(key);
      snapshots.set(key, value);
      if (snapshots.size > limit) {
        const first = snapshots.keys().next().value;
        if (first !== undefined) snapshots.delete(first);
      }
    },
  };
}
