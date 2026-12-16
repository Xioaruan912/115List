import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

export function PosterGrid<T>({
  items,
  size,
  render,
}: {
  items: T[];
  size: number;
  render: (item: T, index: number) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: Math.min(1336, innerWidth - 64), top: 0 });
  useLayoutEffect(() => {
    const el = root.current!;
    const measure = () => {
      const { width: w, top: y } = el.getBoundingClientRect();
      const top = Math.round(y + scrollY);
      if (w) setBox((b) => (b.w === w && b.top === top ? b : { w, top }));
    };
    measure();
    if (!window.ResizeObserver) return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(el.closest("main")!);
    return () => observer.disconnect();
  }, []);
  const small = box.w < 576,
    gap = small ? 10 : 20;
  const cols = small ? 4 - size : Math.max(1, Math.floor((box.w + gap) / ([120, 150, 196][size] + gap)));
  const height = Math.ceil(((box.w - gap * (cols - 1)) / cols) * 1.5) + 80 + (small ? 20 : 28);
  const rows = useWindowVirtualizer<HTMLDivElement>({
    count: Math.ceil(items.length / cols),
    estimateSize: () => height,
    overscan: 3,
    scrollMargin: box.top,
    useFlushSync: false,
  });
  useLayoutEffect(() => rows.measure(), [height, cols, box.top, rows]);
  return (
    <div
      ref={root}
      data-poster-grid=""
      className="relative"
      style={{ height: rows.getTotalSize() }}
      onKeyDown={(e) => {
        const i = Number((e.target as HTMLElement).closest<HTMLElement>("[data-card]")?.dataset.card);
        const step = (
          {
            ArrowUp: -cols,
            ArrowDown: cols,
            ArrowLeft: -1,
            ArrowRight: 1,
            Home: -i,
            End: items.length - i - 1,
          } as Record<string, number>
        )[e.key];
        const index = i + step;
        if (!Number.isInteger(index) || !items[index]) return;
        e.preventDefault();
        rows.scrollToIndex(Math.floor(index / cols), { align: "center" });
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            root.current?.querySelector<HTMLButtonElement>('[data-card="' + index + '"] button')?.focus(),
          ),
        );
      }}
    >
      {rows.getVirtualItems().map((row) => (
        <div
          key={row.key}
          className="absolute inset-x-0 top-0 grid"
          style={{
            transform: "translateY(" + Math.max(0, row.start - box.top) + "px)",
            gridTemplateColumns: "repeat(" + cols + ",minmax(0,1fr))",
            columnGap: gap,
          }}
        >
          {items.slice(row.index * cols, (row.index + 1) * cols).map((item, n) => {
            const index = row.index * cols + n;
            return (
              <div key={index} data-card={index} className="min-w-0 [&>button]:w-full">
                {render(item, index)}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
