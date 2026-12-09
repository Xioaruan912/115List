import { motion, useReducedMotion } from "motion/react";
import { useLayoutEffect, useRef } from "react";
import { useLite } from "../lib/lite";
import { isInside } from "../lib/path";
import { DirectoryView } from "./DirectoryView";

/** Keep only the active directory interactive; scroll/cache remain keyed by path. */
export function Stage({ path }: { path: string }) {
  const main = useRef<HTMLElement>(null);
  const committedPath = useRef(path);
  const previous = committedPath.current;
  const change = previous !== path;
  const moveFocus = change && main.current?.contains(document.activeElement);
  const reduced = useReducedMotion();
  const lite = useLite();
  useLayoutEffect(() => {
    committedPath.current = path;
    if (moveFocus) main.current?.focus({ preventScroll: true });
  }, [path, moveFocus]);

  const y = isInside(path, previous) ? 4 : isInside(previous, path) ? -4 : 0;
  return (
    <main ref={main} tabIndex={-1} aria-label="文件列表" className="fixed inset-0 overflow-hidden outline-none">
      <motion.div key={path} className="absolute inset-0"
        initial={change && !reduced && !lite ? { opacity: 0.9, y } : false}
        animate={{ opacity: 1, y: 0 }} transition={{ duration: reduced || lite ? 0 : 0.13, ease: "easeOut" }}>
        <DirectoryView path={path} />
      </motion.div>
    </main>
  );
}
