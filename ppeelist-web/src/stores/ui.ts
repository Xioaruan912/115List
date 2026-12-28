import { create } from "zustand";
import type { Magnet } from "../lib/magnets";
import { makeTransferTaskLink, type TransferTaskLink } from "../lib/transferTaskLink";
import { Role, type Obj } from "../lib/types";
import type { MiniReturn } from "./miniVideo";
import { useProfiles } from "./profiles";
import { useSession } from "./session";

export type Dialog =
  | { kind: "mkdir"; dir: string }
  | { kind: "rename"; dir: string; obj: Obj }
  | { kind: "delete"; dir: string; names: string[] }
  | { kind: "transfer"; mode: "move" | "copy"; dir: string; names: string[] }
  | { kind: "info"; dir: string; obj: Obj }
  | { kind: "offline"; dir: string }
  | { kind: "share115"; dir: string }
  | { kind: "subtitle-search"; path: string; isDir?: boolean; title?: string }
  | { kind: "decompress"; dir: string; obj: Obj; innerPath: string; archivePass: string }
  | { kind: "share"; dir: string; names: string[] }
  | { kind: "shares" }
  /** `then`: the dialog to go back to once a poster is chosen (整理 asks again with the new film). */
  | { kind: "poster"; name: string; dir?: string; then?: Dialog }
  | { kind: "tmdb-rename"; targets: { path: string; only?: string[] }[] }
  | { kind: "resources"; query?: string; items?: Magnet[]; base?: string; folder?: string }
  | { kind: "account" };

export interface Rect { x: number; y: number; width: number; height: number }

interface DirectorySelectionScope {
  owner: symbol;
  dir: string;
  actor: string | null;
  items: readonly Obj[] | null;
  byName: ReadonlyMap<string, Obj>;
}
type ReadyDirectoryScope = DirectorySelectionScope & { items: readonly Obj[] };
const emptySelection: ReadonlySet<string> = new Set();

export function directorySelectionActor(): string | null {
  const { me, status } = useSession.getState();
  const { activeId, activeLocked, loadFailed, loaded } = useProfiles.getState();
  if (status !== "ready" || !me || (me.role !== Role.Guest && (!loaded || loadFailed || activeLocked))) return null;
  return JSON.stringify([me.id, me.username, me.base_path, activeId]);
}

export function makeDirectorySelectionScope(owner: symbol, dir: string, actor: string | null, items: readonly Obj[] | null): DirectorySelectionScope {
  return { owner, dir, actor, items, byName: new Map(items?.map(item => [item.name, item])) };
}

function readyDirectoryScope(state: UiState, dir: string): ReadyDirectoryScope | null {
  const scope = state.directorySelection;
  return scope?.dir === dir && scope.items && scope.actor && scope.actor === directorySelectionActor()
    ? (scope as ReadyDirectoryScope) : null;
}

/** Actions resolve against the current, committed listing, not a captured array or mounted tiles. */
export function readDirectorySelection(dir: string, expected?: DirectorySelectionScope | null) {
  const state = useUi.getState();
  const scope = readyDirectoryScope(state, dir);
  if (!scope || (expected !== undefined && scope !== expected)) return null;
  return { scope, names: state.selectionDir === dir && state.selectionActor === scope.actor ? state.selected : emptySelection };
}

interface UiState {
  viewer: { dir: string; name: string; origin: Rect | null; miniReturn?: MiniReturn } | null;
  palette: boolean;
  dialog: Dialog | null;
  menu: { x: number; y: number; dir: string; obj: Obj | null } | null;
  uploads: boolean;
  transferTaskTarget: (TransferTaskLink & { actor: string }) | null;
  tasks: boolean;
  selected: Set<string>;
  selectionDir: string;
  selectionActor: string | null;
  directorySelection: DirectorySelectionScope | null;
  publishDirectorySelection: (scope: DirectorySelectionScope) => void;
  suspendDirectorySelection: (owner: symbol) => void;
  releaseDirectorySelection: (owner: symbol) => void;
  openViewer: (dir: string, name: string, origin: Rect | null, miniReturn?: MiniReturn) => void;
  closeViewer: () => void;
  setPalette: (open: boolean) => void;
  openDialog: (dialog: Dialog) => void;
  closeDialog: () => void;
  openMenu: (menu: UiState["menu"]) => void;
  closeMenu: () => void;
  setUploads: (open: boolean) => void;
  openTransferTasks: (type: TransferTaskLink["type"], ids: readonly string[]) => void;
  clearTransferTaskTarget: () => void;
  setTasks: (open: boolean) => void;
  select: (dir: string, names: Iterable<string>) => void;
  toggle: (dir: string, name: string) => void;
  clearSelection: () => void;
}

export const useUi = create<UiState>((set, getState) => ({
  viewer: null,
  palette: false,
  dialog: null,
  menu: null,
  uploads: false,
  transferTaskTarget: null,
  tasks: false,
  selected: new Set(),
  selectionDir: "",
  selectionActor: null,
  directorySelection: null,
  publishDirectorySelection: scope => set(state => {
    if (state.directorySelection === scope || scope.actor !== directorySelectionActor()) return state;
    const same = state.selectionDir === scope.dir && state.selectionActor === scope.actor;
    const kept = same && scope.items ? [...state.selected].filter(name => scope.byName.has(name)) : [];
    return {
      directorySelection: scope,
      selected: same && kept.length === state.selected.size ? state.selected : new Set(kept),
      selectionDir: kept.length ? scope.dir : "",
      selectionActor: kept.length ? scope.actor : null,
      // A menu created for the old view should never dispatch an old set of names.
      menu: null,
    };
  }),
  suspendDirectorySelection: owner => set(state => {
    const scope = state.directorySelection;
    return scope?.owner === owner && scope.items
      ? { directorySelection: makeDirectorySelectionScope(owner, scope.dir, scope.actor, null), menu: null }
      : state;
  }),
  releaseDirectorySelection: owner => set(state => state.directorySelection?.owner === owner
    ? { directorySelection: null, selected: new Set(), selectionDir: "", selectionActor: null, menu: null }
    : state),
  openViewer: (dir, name, origin, miniReturn) => set({ viewer: { dir, name, origin, miniReturn }, menu: null }),
  closeViewer: () => set({ viewer: null }),
  setPalette: palette => set({ palette, menu: null }),
  openDialog: dialog => set({ dialog, menu: null, palette: false }),
  closeDialog: () => set({ dialog: null }),
  openMenu: menu => set({ menu }),
  closeMenu: () => set({ menu: null }),
  setUploads: uploads => set({ uploads, transferTaskTarget: null }),
  openTransferTasks: (type, ids) => {
    const actor = directorySelectionActor();
    const link = makeTransferTaskLink(type, ids);
    if (actor && link) set({ uploads: true, transferTaskTarget: { ...link, actor } });
  },
  clearTransferTaskTarget: () => set({ transferTaskTarget: null }),
  setTasks: tasks => set({ tasks }),
  select: (dir, names) => {
    const scope = readyDirectoryScope(getState(), dir);
    if (!scope) return;
    const chosen = new Set([...names].filter(name => scope.byName.has(name)));
    set({ selectionDir: chosen.size ? dir : "", selectionActor: chosen.size ? scope.actor : null, selected: chosen });
  },
  toggle: (dir, name) => {
    const active = readDirectorySelection(dir);
    if (!active?.scope.byName.has(name)) return;
    const current = new Set(active.names);
    if (current.has(name)) current.delete(name);
    else current.add(name);
    set({ selectionDir: current.size ? dir : "", selectionActor: current.size ? active.scope.actor : null, selected: current });
  },
  clearSelection: () => set({ selected: new Set(), selectionDir: "", selectionActor: null }),
}));

/** Rect of an element in viewport coordinates. */
export function rectOf(element: Element | null | undefined): Rect | null {
  if (!element) return null;
  const { x, y, width, height } = element.getBoundingClientRect();
  return { x, y, width, height };
}

// Close overlays whenever account or active profile changes or locks.
let prevOverlayActor = "";
function syncOverlayActor() {
  const me = useSession.getState().me;
  const p = useProfiles.getState();
  const next = `${me?.id ?? 0}:${p.activeId}:${p.activeLocked}`;
  if (prevOverlayActor && prevOverlayActor !== next) {
    useUi.setState(s =>
      s.dialog || s.menu || s.palette || s.tasks || s.uploads || s.transferTaskTarget
        ? { dialog: null, menu: null, palette: false, tasks: false, uploads: false, transferTaskTarget: null }
        : s,
    );
  }
  prevOverlayActor = next;
}
useSession.subscribe(syncOverlayActor);
useProfiles.subscribe(syncOverlayActor);
