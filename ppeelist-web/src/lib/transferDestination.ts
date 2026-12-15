import { isInside, join, normalize } from "./path";

interface SourceView {
  readonly owner: symbol;
  readonly actor: string | null;
  readonly dir: string;
  readonly byName: ReadonlyMap<string, { is_dir: boolean }>;
}

type DestinationDecision =
  | { kind: "allowed" }
  | { kind: "same-directory" }
  | { kind: "inside-folder"; name: string }
  | { kind: "source-unavailable" };

/** A UI guard on the committed directory view, not a drive or permission check. */
export function checkTransferDestination(
  src: string,
  dst: string,
  names: readonly string[],
  opened: SourceView | null,
  current: SourceView | null,
): DestinationDecision {
  const source = normalize(src);
  const destination = normalize(dst);
  if (!opened?.actor || !current || opened.owner !== current.owner || opened.actor !== current.actor ||
      normalize(opened.dir) !== source || normalize(current.dir) !== source || !names.length) return { kind: "source-unavailable" };

  const folders: string[] = [];
  for (const name of names) {
    if (!name || name === "." || name === ".." || /[/\\]/.test(name)) return { kind: "source-unavailable" };
    const previous = opened.byName.get(name);
    const now = current.byName.get(name);
    if (!previous || !now || typeof now.is_dir !== "boolean" || previous.is_dir !== now.is_dir) return { kind: "source-unavailable" };
    if (now.is_dir) folders.push(name);
  }

  if (source === destination) return { kind: "same-directory" };
  const blocked = folders.find(name => isInside(destination, join(source, name)));
  return blocked ? { kind: "inside-folder", name: blocked } : { kind: "allowed" };
}
