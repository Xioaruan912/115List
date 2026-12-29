import { syncLibrary } from "../lib/librarySync";
import { CheckIcon, FileIcon, FilmSlateIcon, SealCheckIcon, SubtitlesIcon, FolderSimpleIcon, FilmStripIcon, WarningIcon, TrashIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { posters, posterSrc } from "../api/posters";
import { doable, tmdbRename, type RenameInherit, type RenameItem, type RenamePlan, type RenameRecoveryRun } from "../api/rename";
import { passwordFor } from "../hooks/useDir";
import * as actions from "../lib/actions";
import { undoRun } from "../lib/undo";
import { reason } from "../lib/errors";
import { formatBytes } from "../lib/format";
import { spring } from "../lib/motion";
import { basename, encodePath, join, parent } from "../lib/path";
import { toast, useToasts } from "../stores/toast";
import { useUi } from "../stores/ui";
import { useSession } from "../stores/session";
import { useProfiles } from "../stores/profiles";
import { ErrorState } from "./ErrorState";
import { Sheet } from "./Sheet";
import { organize } from "../api/organize";

/**
 * Rename a folder's videos after TMDB. The plan arrives as a departures board:
 * each row shows the name on the drive and the name it would get. People keep
 * or drop rows; applying renames one row at a time and each new name flips into
 * place as the drive confirms it. Nothing changes before "整理". Several folders
 * (a multi-selection) are planned one after another, each under its own poster.
 * A folder brings its subfolders along (a series' seasons, a "Subs" folder):
 * they are planned after it and, when they name nothing themselves, after it.
 * A season nothing pins down waits for the person to pick it.
 */
const WHY: Record<NonNullable<RenameItem["reason"]>, string> = {
  same: "已是标准名",
  "no-episode": "未识别集数",
  several: "含多部影片",
  conflict: "重名冲突",
  unknown: "TMDB 未匹配",
  "pick-season": "需先选季",
  inner: "保留子目录",
  version: "多版本，确认后勾选",
  spill: "可拆开合集",
};

type RowState = { status: "busy" } | { status: "done" } | { status: "error"; message: string };

/** Puts a 整理 run back and reloads what it touched. */

/** A folder to plan; `only` limits it to chosen files (and their subtitles), leaving the folder's name alone. */
export interface RenameTarget { path: string; only?: string[] }

/** A folder of the sheet: a target, or a subfolder found below one (depth > 0). */
interface Entry extends RenameTarget { depth: number }

type Loaded = { status: "loading" } | { status: "ok"; plan: RenamePlan } | { status: "error"; error: unknown };

const rowKey = (path: string, name: string): string => `${path}\n${name}`;

/** The rows of one plan this sheet shows: chosen files and the subtitles that follow them. */
function filesOf(plan: RenamePlan, only?: string[]): RenameItem[] {
  const files = plan.items.filter(item => item.kind !== "folder");
  if (!only) return files;
  const picked = new Set(only);
  const bases = only.map(name => name.replace(/\.[^.]+$/, "") + ".");
  return files.filter(item => picked.has(item.old) || (item.kind === "subtitle" && bases.some(base => item.old.startsWith(base))));
}

/** The nearest folder above `path` in the sheet that found a film or series. */
function inheritFor(path: string, list: Entry[], plans: Record<string, Loaded>): RenameInherit | undefined {
  let best: { at: string; plan: RenamePlan } | undefined;
  for (const entry of list) {
    const state = plans[entry.path];
    if (entry.only || !path.startsWith(entry.path + "/") || state?.status !== "ok") continue;
    if (!state.plan.subject || state.plan.reason) continue;
    if (!best || entry.path.length > best.at.length) best = { at: entry.path, plan: state.plan };
  }
  return best?.plan.subject ? { kind: best.plan.subject.kind, id: best.plan.subject.id, season: best.plan.season || undefined, film: best.plan.film || undefined } : undefined;
}

/**
 * A folder already organized (by the organizer or by hand) is locked: 整理 says
 * so and asks before going again, since organizing twice moves things twice.
 * While the organizer is working on it, nobody organizes it at the same time.
 */
export function TmdbRename({ targets, onClose }: { targets: RenameTarget[]; onClose: () => void }) {
  const one = targets.length === 1 && !targets[0].only ? targets[0].path : "";
  const accountKey = useSession(state => state.me?.id ?? 0);
  const profileKey = useProfiles(state => state.activeId);
  const profileLocked = useProfiles(state => state.activeLocked);
  const actor = `${accountKey}:${profileKey}:${profileLocked}`;
  const openedBy = useRef(actor);
  const actorChanged = actor !== openedBy.current;
  useEffect(() => {
    if (actorChanged) onClose();
  }, [actorChanged, onClose]);
  const state = useQuery({ queryKey: ["organize", accountKey, one], queryFn: () => organize.pending(one), enabled: !!one && !actorChanged, retry: false, staleTime: 5_000 });
  const recent = useQuery({ queryKey: ["organize-recent", accountKey], queryFn: organize.recent, enabled: !!one && !actorChanged, retry: false, staleTime: 3_000 });
  const [unlocked, setUnlocked] = useState(false);
  const entered = useRef("");
  const targetKey = targets.map(t => `${t.path}:${(t.only ?? []).join(",")}`).join("|");
  if (actorChanged) return null;
  if (entered.current !== targetKey) {
    if (one && (state.isPending || recent.isPending)) {
      return (
        <Sheet open onClose={onClose} title="整理" width={640}>
          <PlanSkeleton />
        </Sheet>
      );
    }
    const busy = one && recent.data?.active.some(a => a.state === "organizing" && (a.path === one || one.startsWith(a.path + "/") || a.path.startsWith(one + "/")));
    if (busy) {
      return (
        <Sheet open onClose={onClose} title="正在自动整理" width={480}
          footer={<div className="flex justify-end"><button className="btn btn-primary" onClick={onClose}>知道了</button></div>}>
          <p className="text-[14px] leading-relaxed text-muted">服务器正在自动整理「{basename(one)}」。同时再整理一次会把文件挪来挪去，等它做完，文件夹页面会显示结果。</p>
        </Sheet>
      );
    }
    if (one && state.data?.self === "done" && !unlocked) {
      return (
        <Sheet open onClose={onClose} title="已经整理好了" width={480}
          footer={<div className="flex justify-end gap-2">
            <button className="btn btn-line" onClick={() => setUnlocked(true)}>仍要重新整理</button>
            <button className="btn btn-primary" onClick={onClose}>不用了</button>
          </div>}>
          <p className="text-[14px] leading-relaxed text-muted">「{basename(one)}」已经整理过了（自动整理或手动）。再整理一次通常没有必要；如果名字或位置确实不对，可以重新整理。只能撤销已记录的改名和移动，删除的文件不会还原。</p>
        </Sheet>
      );
    }
    entered.current = targetKey;
  }
  return <TmdbRenameSheet key={`${actor}:${targetKey}`} targets={targets} scope={accountKey + ":" + profileKey} onClose={onClose} />;
}

function TmdbRenameSheet({ targets: chosen, scope, onClose }: { targets: RenameTarget[]; scope: string; onClose: () => void }) {
  const client = useQueryClient();
  const [location, navigate] = useLocation();
  const [targets, setTargets] = useState<Entry[]>([]);
  const [expanding, setExpanding] = useState(true);
  const [loaded, setLoadedState] = useState<Record<string, Loaded>>({});
  const plansRef = useRef<Record<string, Loaded>>({});
  const setLoaded = useCallback((update: (prev: Record<string, Loaded>) => Record<string, Loaded>): void => {
    plansRef.current = update(plansRef.current);
    setLoadedState(plansRef.current);
  }, []);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [running, setRunning] = useState(false);
  const mountedRef = useRef(true);
  const replanGen = useRef<Record<string, number>>({});
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const [recoveryResult, setRecoveryResult] = useState<Record<string, RenameRecoveryRun>>({});
  const [resumeID, setResumeID] = useState("");
  const recoveryHistory = useQuery({
    queryKey: ["rename-recovery", scope],
    queryFn: tmdbRename.recovery,
    enabled: chosen.length > 0,
    staleTime: 0,
    retry: false,
  });
  const [finished, setFinished] = useState(false);
  const multi = targets.length > 1 || chosen.length > 1;
  const folderCount = targets.filter(target => !target.only).length;
  const fileCount = targets.reduce((sum, target) => sum + (target.only?.length ?? 0), 0);
  const title = !multi && folderCount ? "整理"
    : `整理${[folderCount ? ` ${folderCount} 个文件夹` : "", fileCount ? ` ${fileCount} 个文件` : ""].filter(Boolean).join(" 和")}`;

  // Plans load one folder after another, parents before their subfolders:
  // TMDB is asked a few times per folder, and a subfolder goes by its parent.
  const load = useCallback(async (list: Entry[], all: Entry[], alive: () => boolean, season?: number): Promise<void> => {
    for (const target of list) {
      if (!alive()) return;
      setLoaded(prev => ({ ...prev, [target.path]: { status: "loading" } }));
      try {
        const inherit = target.depth > 0 ? inheritFor(target.path, all, plansRef.current) : undefined;
        const plan = await tmdbRename.plan(target.path, passwordFor(target.path), target.only, season, inherit);
        if (alive()) {
          setLoaded(prev => ({ ...prev, [target.path]: { status: "ok", plan } }));
          // Risky rows, especially deletions, require an explicit selection.
          const versions = plan.items.filter(item => (item.reason === "version" && item.new) || item.action === "spill" || item.action === "delete" || item.matched_by === "folder").map(item => rowKey(target.path, item.old));
          if (versions.length) setOff(prev => new Set([...prev, ...versions]));
        }
      } catch (error) {
        if (alive()) setLoaded(prev => ({ ...prev, [target.path]: { status: "error", error } }));
      }
    }
    if (!alive() || season !== undefined) return;
    // Mark a folder organized only when its entire loaded subtree contains real media and zero pending work.
    const tidy = list
      .filter(target => {
        if (target.only) return false;
        const prefix = target.path + "/";
        const subtree = all.filter(entry => entry.path === target.path || entry.path.startsWith(prefix));
        if (!subtree.length) return false;
        const subPlans = subtree.map(entry => plansRef.current[entry.path]);
        if (subPlans.some(state => state?.status !== "ok")) return false;
        const plans = subPlans.map(state => (state as Extract<Loaded, { status: "ok" }>).plan);
        const hasMedia = plans.some(plan => plan.shelf || plan.items.some(item => item.kind === "video"));
        if (!hasMedia) return false;
        return plans.every(plan =>
          !!plan.subject &&
          !plan.reason &&
          !plan.need &&
          !plan.items.some(item => item.kind === "folder" && item.new) &&
          !filesOf(plan, undefined).some(doable) &&
          !plan.items.some(item => item.action === "unwrap" || item.action === "up" || item.action === "spill" || item.action === "delete" || item.reason === "version"),
        );
      })
      .map(target => target.path);
    if (tidy.length) void organize.mark(tidy, false).then(() => client.invalidateQueries({ queryKey: ["organize"] })).catch(() => undefined);
  }, [setLoaded, client]);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const all: Entry[] = [];
      for (const target of chosen) {
        if (target.only) { all.push({ ...target, depth: 0 }); continue; }
        try {
          const { folders } = await tmdbRename.tree(target.path, passwordFor(target.path));
          const seen = new Set(all.map(entry => entry.path));
          for (const folder of folders) if (!seen.has(folder.path)) all.push({ path: folder.path, depth: folder.depth });
        } catch {
          all.push({ ...target, depth: 0 });
        }
      }
      if (!alive) return;
      setTargets(all);
      setExpanding(false);
      await load(all, all, () => alive);
    })();
    return () => { alive = false; };
  }, [chosen, load]);

  const sections = targets.map(target => {
    const state = loaded[target.path];
    const plan = state?.status === "ok" ? state.plan : null;
    const files = (plan ? filesOf(plan, target.only) : []).filter(item => {
      if (item.action !== "unwrap") return true;
      const child = loaded[join(target.path, item.old)];
      return !(child?.status === "ok" && child.plan.items.some(sub => sub.action === "up"));
    });
    // A folder the one above opens up (多一层) keeps its name: it goes away.
    const above = loaded[parent(target.path)];
    const unwrapped = above?.status === "ok"
      && !(plan?.items.some(sub => sub.action === "up"))
      && above.plan.items.some(item => item.action === "unwrap" && item.old === basename(target.path));
    const folder = plan && !target.only && !unwrapped && plan.need !== "season" ? plan.items.find(item => item.kind === "folder" && item.new) : undefined;
    return { target, state, plan, files, folder };
  });
  const canSelect = (plan: RenamePlan | null, item: RenameItem) => doable(item) && (!plan?.recovery || plan.recovery.rows.includes(item.old));
  const keys = sections.flatMap(({ target, files, folder, plan }) => [
    ...(folder ? [rowKey(target.path, folder.old)] : []),
    ...files.filter(item => canSelect(plan, item)).map(item => rowKey(target.path, item.old)),
  ]);
  const count = keys.filter(key => !off.has(key)).length;
  const ready = expanding ? 0 : sections.filter(section => section.state && section.state.status !== "loading").length;
  const waiting = sections.filter(section => section.plan?.need === "season").length;
  const anything = keys.length > 0;

  const toggle = (key: string): void => setOff(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const apply = async (): Promise<void> => {
    setRunning(true);
    const batch = crypto.randomUUID(); // this run, to put it back (撤销)
    let done = 0;
    let failed = 0;
    let reversible = 0;
    let recoverable = 0;
    let here = decodeURIComponent(location);
    const touched = new Set<string>();
    // Deepest folders first: renaming a folder moves everything below it.
    const order = [...sections].sort((a, b) => b.target.depth - a.target.depth);
    let organized: string[] = [];
    const dropTree = (gone: string): void => {
      for (const p of [...touched]) {
        if (p === gone || p.startsWith(gone + "/")) touched.delete(p);
      }
      organized = organized.filter(p => p !== gone && !p.startsWith(gone + "/"));
    };
    const moveTree = (from: string, to: string): void => {
      if (from === to) return;
      for (const p of [...touched]) {
        if (p === from || p.startsWith(from + "/")) {
          touched.delete(p);
          touched.add(to + p.slice(from.length));
        }
      }
      organized = organized.map(p => (p === from || p.startsWith(from + "/") ? to + p.slice(from.length) : p));
    };
    for (const { target, files, folder, plan } of order) {
      const password = passwordFor(target.path);
      const failedBefore = failed;
      let finalPath = target.path;
      let removedSelf = false;
      if (plan?.recovery) {
        const selected = files.filter(item => canSelect(plan, item) && !off.has(rowKey(target.path, item.old)));
        if (!selected.length) continue;
        setRows(prev => ({ ...prev, ...Object.fromEntries(selected.map(item => [rowKey(target.path, item.old), { status: "busy" as const }])) }));
        try {
          const out = await tmdbRename.applyRecovery(plan.recovery.id, selected.map(item => item.old), password);
          setRecoveryResult(prev => ({ ...prev, [out.id]: out }));
          touched.add(target.path);
          for (const item of selected) {
            const row = out.rows.find(r => r.old === item.old);
            const state: RowState = row?.state === "done" ? { status: "done" } : { status: "error", message: row?.issue ?? "尚未完成，可在下方继续或恢复原名" };
            if (state.status === "done") { done++; recoverable++; } else failed++;
            setRows(prev => ({ ...prev, [rowKey(target.path, item.old)]: state }));
          }
        } catch {
          failed += selected.length;
          setRows(prev => ({ ...prev, ...Object.fromEntries(selected.map(item => [rowKey(target.path, item.old), { status: "error" as const, message: "结果暂未确认，请刷新整理任务记录" }])) }));
        }
        continue;
      }
      // Renames first, then ads go, then wrapper folders open (their contents already renamed, deepest first).
      const rank = (item: RenameItem): number => item.action === "spill" ? 3 : item.action === "unwrap" || item.action === "up" ? 2 : item.action === "delete" ? 1 : 0;
      let didUp = false;
      for (const item of [...files].sort((a, b) => rank(a) - rank(b))) {
        const key = rowKey(target.path, item.old);
        if (!doable(item) || off.has(key)) continue;
        setRows(prev => ({ ...prev, [key]: { status: "busy" } }));
        try {
          const { results } = item.action === "delete" ? await tmdbRename.apply(target.path, password, [], "", undefined, { remove: [item.old], batch })
            : item.action === "unwrap" ? await tmdbRename.apply(target.path, password, [], "", undefined, { unwrap: [item.old], batch })
            : item.action === "up" ? await tmdbRename.apply(target.path, password, [], "", undefined, { up: [item.old], batch })
            // The whole folder opens up into the one above, and goes.
            : item.action === "spill" ? await tmdbRename.apply(parent(target.path), passwordFor(parent(target.path)), [], "", undefined, { unwrap: [basename(target.path)], batch })
            : await tmdbRename.apply(target.path, password, [{ old: item.old, new: item.new ?? item.old, into: item.into }], "", undefined, { batch });
          if (!results[0]) throw new Error("服务器未确认此项操作");
          if (results[0].undoable) reversible++;
          if (results[0].error) throw new Error(results[0].error);
          done++;
          if (item.action === "unwrap") {
            const inner = join(target.path, item.old);
            dropTree(inner);
            touched.add(target.path);
            if (here === inner || here.startsWith(inner + "/")) {
              here = target.path;
              navigate(encodePath(here), { replace: true });
            }
          } else if (item.action === "spill") {
            removedSelf = true;
            dropTree(target.path);
            touched.add(parent(target.path));
            if (here === target.path || here.startsWith(target.path + "/")) {
              here = parent(target.path);
              navigate(encodePath(here), { replace: true });
            }
          } else if (item.action === "up") {
            didUp = true;
            touched.add(parent(target.path));
          } else {
            touched.add(target.path);
          }
          setRows(prev => ({ ...prev, [key]: { status: "done" } }));
        } catch (error) {
          failed++;
          setRows(prev => ({ ...prev, [key]: { status: "error", message: reason(error) } }));
        }
      }
      if (didUp && !folder?.new && files.every(item => !doable(item) || off.has(rowKey(target.path, item.old)) || item.action === "up" || item.action === "delete")) {
        removedSelf = true;
        dropTree(target.path);
        if (here === target.path || here.startsWith(target.path + "/")) {
          here = parent(target.path);
          navigate(encodePath(here), { replace: true });
        }
      }
      const folderKey = folder ? rowKey(target.path, folder.old) : "";
      if (folder?.new && !off.has(folderKey)) {
        setRows(prev => ({ ...prev, [folderKey]: { status: "busy" } }));
        try {
          const subject = plan?.series_first ? { kind: "movie", id: plan.series_first }
            : plan?.subject ? { kind: plan.subject.kind, id: plan.subject.id, season: plan.season || undefined } : undefined;
          const out = await tmdbRename.apply(target.path, password, [], folder.new, subject, { batch });
          if (!out.results[0]) throw new Error("服务器未确认此项操作");
          if (out.results[0].undoable) reversible++;
          if (out.results[0].error) throw new Error(out.results[0].error);
          done++;
          const moved = out.path || join(parent(target.path), folder.new);
          finalPath = moved;
          moveTree(target.path, moved);
          touched.add(moved);
          touched.add(parent(target.path));
          if (here === target.path || here.startsWith(target.path + "/")) {
            here = moved + here.slice(target.path.length);
            navigate(encodePath(here), { replace: true });
          }
          setRows(prev => ({ ...prev, [folderKey]: { status: "done" } }));
        } catch (error) {
          failed++;
          setRows(prev => ({ ...prev, [folderKey]: { status: "error", message: reason(error) } }));
        }
      }
      // Gone through without a failure: no longer waiting to be organized (整理模式, the download nudge).
      if (failed === failedBefore && !target.only && !removedSelf && plan?.need !== "season") organized.push(finalPath);
    }
    await tmdbRename.finish(batch).catch(() => undefined); // an interrupted connection falls back to the idle lease
    if (organized.length) {
      void organize.mark([...new Set(organized)], false)
        .then(() => {
          void client.invalidateQueries({ queryKey: ["organize"] });
          void client.invalidateQueries({ queryKey: ["organize-recent"] });
          void client.invalidateQueries({ queryKey: ["tgvio-inbox"] });
        })
        .catch(() => undefined);
    }
    void client.invalidateQueries({ queryKey: ["organize-check"] });
    void client.invalidateQueries({ queryKey: ["organize-recent"] });
    void client.invalidateQueries({ queryKey: ["tgvio-inbox"] });
    setRunning(false);
    setFinished(true);
    for (const path of touched) void actions.reload(path, false);
    void client.invalidateQueries({ queryKey: ["posters"] });
    void syncLibrary(client);
    void recoveryHistory.refetch();
    if (recoverable > 0 && failed === 0 && reversible === 0) toast.success("整理好了", `完成 ${done} 项，可在整理任务记录恢复原名`);
    else if (reversible > 0) useToasts.getState().push({
      tone: failed ? "error" : "success", title: failed ? "部分整理未完成" : "整理好了",
      detail: `完成 ${done} 项${failed ? `，失败 ${failed} 项` : ""}；可撤销 ${reversible} 项已记录的改名或移动`,
      action: { label: "撤销已记录项", run: () => void undoRun(batch) },
    }, 8000);
    else if (failed === 0) toast.success("整理好了", `完成 ${done} 项，没有可撤销记录`);
    else toast.error(`有 ${failed} 个没改成`, new Error(`${done} renamed, ${failed} failed`));
  };

  // Closing while renaming does not stop it: the renames go on in the
  // background and the toast at the end reports how they went.
  const close = (): void => {
    if (running) toast.info("在后台继续整理", "改完会告诉你结果，可以接着做别的");
    onClose();
  };

  const single = !multi ? sections[0] : null;
  const rootOf = (path: string): string => chosen.find(target => path === target.path || path.startsWith(target.path + "/"))?.path ?? path;
  const label = (target: Entry): string => target.depth > 0 ? basename(rootOf(target.path)) + target.path.slice(rootOf(target.path).length) : basename(target.path);
  const replan = (target: Entry, season: number): void => {
    const gen = (replanGen.current[target.path] = (replanGen.current[target.path] ?? 0) + 1);
    const alive = () => mountedRef.current && replanGen.current[target.path] === gen;
    const below = targets.filter(entry => entry.path.startsWith(target.path + "/") && plansRef.current[entry.path]?.status === "ok"
      && (plansRef.current[entry.path] as { plan: RenamePlan }).plan.inherited);
    const prefixes = [target, ...below].map(entry => entry.path + "\n");
    setOff(prev => new Set([...prev].filter(key => !prefixes.some(prefix => key.startsWith(prefix)))));
    void load([target], targets, alive, season).then(() => {
      if (alive()) return load(below, targets, alive);
    });
  };
  // Which film a folder is: its cover, and what it is named after. Back here afterwards, planned again.
  const changeFilm = (target: Entry): void => useUi.getState().openDialog({ kind: "poster", name: basename(target.path), dir: parent(target.path), then: { kind: "tmdb-rename", targets: chosen } });
  // Nothing to do here (a shelf of one's own, not a film): 整理模式 stops showing it.
  const settle = (): void => {
    const paths = chosen.filter(target => !target.only).map(target => target.path);
    void organize.mark(paths, false).then(() => {
      void client.invalidateQueries({ queryKey: ["organize"] });
      void client.invalidateQueries({ queryKey: ["organize-recent"] });
      void client.invalidateQueries({ queryKey: ["tgvio-inbox"] });
      toast.success("不再提示整理", paths.length > 1 ? `${paths.length} 项` : basename(paths[0] ?? ""));
    }).catch(error => toast.error("没有标记成功", error));
    onClose();
  };
  const recordedRuns = Object.values({ ...recoveryResult, ...Object.fromEntries((recoveryHistory.data?.items ?? [])
    .filter(run => chosen.some(target => target.path === run.path) && Date.parse(run.updated) >= Date.parse(recoveryResult[run.id]?.updated ?? "1970-01-01")).map(run => [run.id, run])) })
    .sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated)).slice(0, 5);
  const resume = async (run: RenameRecoveryRun, action: "resume" | "restore"): Promise<void> => {
    setResumeID(run.id);
    try {
      const out = await tmdbRename.continueRecovery(run.id, action, passwordFor(run.path));
      setRecoveryResult(prev => ({ ...prev, [out.id]: out }));
      void actions.reload(run.path, false);
    } catch (error) {
      toast.error("未确认任务结果，请刷新记录", error);
    } finally {
      setResumeID("");
      void recoveryHistory.refetch();
    }
  };
  const unsettled = !finished && !running && chosen.some(target => !target.only);
  const footer = (multi ? ready > 0 : single?.plan && !single.plan.reason) && (anything || finished) ? (
    <div className="flex w-full flex-wrap items-center justify-end gap-2">
      <div className="mr-auto flex items-center gap-1">
        {!finished && keys.length > 1 && (
          <button type="button" className="btn btn-ghost h-10 px-2.5 text-[13px]" disabled={running}
            onClick={() => setOff(off.size ? new Set() : new Set(keys))}>
            {off.size ? "全选" : "全不选"}
          </button>
        )}
        {unsettled && <button type="button" className="btn btn-ghost h-10 px-2.5 text-[13px] text-muted" onClick={settle} title="以后整理模式不再显示">不用整理</button>}
      </div>
      <div className="flex items-center gap-2">
        <button type="button" className="btn btn-ghost h-10 px-3 text-[13px]" onClick={close}>{finished ? "完成" : running ? "后台继续" : "取消"}</button>
        {!finished && (
          <button type="button" className="btn btn-primary h-10 px-3.5 text-[13px]" disabled={running || count === 0 || ready < targets.length} onClick={() => void apply()}>
            {running ? "正在改名…" : ready < targets.length ? `查询中 ${ready}/${targets.length}` : `整理 ${count} 项`}
          </button>
        )}
      </div>
    </div>
  ) : unsettled && !expanding && ready === targets.length ? (
    <>
      <button type="button" className="btn btn-ghost text-muted" onClick={settle} title="以后整理模式不再显示">不用整理</button>
      <button type="button" className="btn btn-ghost" onClick={close}>关闭</button>
    </>
  ) : undefined;

  return (
    <Sheet open onClose={close} title={title} width={640} footer={footer}>
      {expanding && !multi && <PlanSkeleton />}
      {multi && (
        <p className="mb-4 flex items-center gap-2 text-[12.5px] text-faint">
          {ready < targets.length && <span className="loader-bars -my-2 scale-50" aria-hidden><i /><i /><i /><i /></span>}
          {expanding ? "正在看有哪些子文件夹…"
            : ready < targets.length ? `正在向 TMDB 查询，${ready}/${targets.length}`
            : waiting ? `有 ${waiting} 个文件夹要先选是第几季，其余的可以直接整理`
            : "名字来自 TMDB。逐条看一眼，不要的点掉。"}
        </p>
      )}
      {(chosen.some(target => target.only) || recordedRuns.length > 0) && (
        <section className="mb-4 rounded-[14px] bg-surface px-4 py-3 text-[13px] hairline" aria-label="整理任务记录">
          <div className="flex items-center justify-between gap-2">
            <p className="font-medium">整理任务记录</p>
            <button className="btn btn-ghost" type="button" onClick={() => void recoveryHistory.refetch()} disabled={recoveryHistory.isFetching}>刷新记录</button>
          </div>
          {recoveryHistory.isError && <p className="text-muted">暂时无法读取记录</p>}
          {recordedRuns.length === 0 && !recoveryHistory.isError && <p className="text-muted">当前文件夹没有已读取的整理任务。</p>}
          {recordedRuns.map(run => (
            <div key={run.id} className="mt-3 border-t border-line pt-2">
              <p className="font-medium">{basename(run.path)} · {run.rows.filter(row => row.state === "done").length}/{run.rows.length} 项完成</p>
              {run.rows.map(row => (
                <p key={row.old} className="break-words text-muted">{row.old}：{row.issue ?? ({
                  ready: "尚未执行", intermediate: "已改名，尚未完成移动", blocked: "需要复核",
                  uncertain: "结果未确认", done: "整理已完成", restored: "已恢复原位置和名称",
                })[row.state]}</p>
              ))}
              <div className="mt-2 flex gap-2">
                {run.rows.some(row => row.state !== "done" && row.state !== "restored") && (
                  <button className="btn btn-line" type="button" disabled={running || !!resumeID} onClick={() => void resume(run, "resume")}>复核并继续</button>
                )}
                {run.rows.some(row => row.state !== "ready" && row.state !== "restored") && (
                  <button className="btn btn-line" type="button" disabled={running || !!resumeID} onClick={() => void resume(run, "restore")}>恢复原位置和名称</button>
                )}
              </div>
            </div>
          ))}
        </section>
      )}
      <div className={multi ? "flex flex-col gap-7" : ""}>
        {sections.map(({ target, state, plan, files, folder }, sectionIndex) => (
          <section key={target.path}>
            {(!state || state.status === "loading") && <PlanSkeleton compact={multi} />}
            {state?.status === "error" && (
              <ErrorState compact error={state.error} onRetry={() => void load([target], targets, () => true)} />
            )}
            {plan?.reason === "no-match" && (multi ? (
              <div className="flex items-center gap-3 rounded-[14px] bg-surface px-4 py-3 hairline">
                <FilmSlateIcon size={20} className="shrink-0 text-faint" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-medium">{label(target)}</p>
                  <p className="text-[12.5px] text-faint">TMDB 上没认出来，先「更换封面」选对再整理</p>
                </div>
              </div>
            ) : (
              <div className="grid place-items-center py-10 text-center">
                <FilmSlateIcon size={36} className="text-faint" />
                <p className="mt-3 text-[15px] font-medium">TMDB 上没认出这部片子</p>
                <p className="mt-1 max-w-[34ch] text-[13px] text-muted">先用「更换封面」选对它是哪一部，再回来整理，名字就有据可依了。</p>
                <button className="btn btn-line mt-5" onClick={() => changeFilm(target)}>
                  <FilmSlateIcon size={15} />更换封面
                </button>
              </div>
            ))}
            {plan && !plan.reason && plan.subject?.kind === "tv" && files.some(item => item.kind === "video") && (
              <SeasonPicker id={plan.subject.id} current={plan.season ?? 0} disabled={running || finished}
                ask={plan.need === "season"} onPick={season => replan(target, season)} />
            )}
            {plan && !plan.reason && (!plan.subject || target.only) && (
              <>
                <motion.p className="flex items-center gap-2 text-[13.5px] font-medium" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={spring.soft}>
                  <FilmStripIcon size={16} className="text-muted" />{target.only ? <>「{basename(target.path)}」里选中的文件</> : <>「{basename(target.path)}」是合集</>}
                  <span className="text-[12.5px] font-normal text-faint">{target.only ? "每个文件按自己的片名或集数" : "每部片按自己的名字，各放进自己的文件夹"}</span>
                </motion.p>
                {target.only && <p className="mt-2 text-[12.5px] text-muted">{plan.recovery ? "可恢复模式：仅限支持原子不覆盖的本地存储，删除和合并不参与。" : "常规整理：此计划不支持中断后继续（例如 115 网盘）。仅已记录的改名和移动可撤销。"}</p>}
                <ul className="mt-2 divide-y divide-line">
                  {folder && (
                    <Row item={folder} on={!off.has(rowKey(target.path, folder.old))} state={rows[rowKey(target.path, folder.old)]} index={0}
                      locked={running || finished} onToggle={() => toggle(rowKey(target.path, folder.old))} />
                  )}
                  {files.map((item, index) => {
                    const key = rowKey(target.path, item.old);
                    return (
                      <Row key={item.old} item={item} on={canSelect(plan, item) && !off.has(key)} state={rows[key]} index={index}
                        locked={running || finished || !canSelect(plan, item)} onToggle={() => toggle(key)} />
                    );
                  })}
                </ul>
              </>
            )}
            {plan && !plan.reason && plan.subject && !target.only && (
              <>
                <motion.div className="flex items-center gap-4" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
                  transition={{ ...spring.soft, delay: multi ? Math.min(sectionIndex, 6) * 0.04 : 0 }}>
                  <div className={`relative shrink-0 overflow-hidden rounded-[10px] bg-surface hairline ${multi ? "h-[54px] w-[36px]" : "h-[84px] w-[56px]"}`}>
                    {plan.subject.poster && <img src={posterSrc(plan.subject.poster, "w185")} alt="" className="size-full object-cover" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className={`truncate font-semibold tracking-tight ${multi ? "text-[14.5px]" : "text-[16px]"}`}>{plan.subject.title}</p>
                    <p className="mt-0.5 truncate text-[12.5px] text-muted">
                      {plan.subject.kind === "tv" ? "剧集" : "电影"}{plan.subject.year ? ` · ${plan.subject.year}` : ""}{plan.subject.season ? ` · 第 ${plan.subject.season} 季` : ""}
                      {multi && <span className="text-faint"> · {label(target)}</span>}
                      {plan.inherited && <span className="text-faint"> · 跟随上级</span>}
                    </p>
                  </div>
                  {!plan.inherited && !running && !finished && (
                    <button className="btn btn-ghost h-8 shrink-0 px-2.5 text-[12.5px]" onClick={() => changeFilm(target)} title="认错了？换成别的片，封面和名字一起改">
                      <FilmSlateIcon size={14} />换一部
                    </button>
                  )}
                </motion.div>
                {!files.some(doable) && !folder && plan.need !== "season" ? (
                  <div className={`${multi ? "mt-3" : "mt-6"} flex items-center gap-2.5 rounded-[14px] bg-surface px-4 py-3 text-[13.5px] hairline`}>
                    <SealCheckIcon size={18} className="text-accent-text" weight="fill" />这里的名字已经很规整了
                  </div>
                ) : (
                  <ul className={`${multi ? "mt-2" : "mt-5"} divide-y divide-line`}>
                    {folder && (
                      <Row item={folder} on={!off.has(rowKey(target.path, folder.old))} state={rows[rowKey(target.path, folder.old)]} index={0}
                        locked={running || finished} onToggle={() => toggle(rowKey(target.path, folder.old))} />
                    )}
                    {files.map((item, index) => {
                      const key = rowKey(target.path, item.old);
                      return (
                        <Row key={item.old} item={item} on={canSelect(plan, item) && !off.has(key)} state={rows[key]} index={index + 1}
                          locked={running || finished || !canSelect(plan, item)} onToggle={() => toggle(key)} />
                      );
                    })}
                  </ul>
                )}
              </>
            )}
          </section>
        ))}
      </div>
    </Sheet>
  );
}

/**
 * Which season the episodes belong to. Read from the folder (its poster or its
 * name) by default; a wrong guess, or names given under a wrong season before,
 * are put right by choosing another one here, which plans the folder again.
 */
function SeasonPicker({ id, current, disabled, ask, onPick }: { id: number; current: number; disabled: boolean; ask?: boolean; onPick: (season: number) => void }) {
  const seasons = useQuery({ queryKey: ["poster-seasons", id], queryFn: () => posters.seasons(id), staleTime: 10 * 60_000, retry: false });
  const list = (seasons.data ?? []).filter(item => item.season > 0);
  if (list.length < 2) return null;
  return (
    <motion.div className={`order-first mb-3 flex flex-wrap items-center gap-1.5 text-[12.5px] ${ask ? "rounded-[14px] bg-surface px-3 py-2.5 hairline" : ""}`}
      initial={ask ? { opacity: 0, y: -6 } : false} animate={{ opacity: 1, y: 0 }} transition={spring.soft}>
      <span className={`mr-1 ${ask ? "w-full pb-1 font-medium text-ink" : "text-faint"}`}>
        {ask ? "这部剧有好几季，这个文件夹是第几季？选好就给出名字" : "按哪一季命名"}
      </span>
      {list.map(item => {
        const on = item.season === current;
        return (
          <motion.button key={item.season} type="button" disabled={disabled || on} onClick={() => onPick(item.season)}
            whileTap={{ scale: 0.94 }} transition={spring.snappy}
            className={`tabular rounded-full px-2.5 py-1 transition-colors ${on ? "bg-accent font-medium text-accent-ink" : "text-muted hairline hover:text-ink"}`}>
            第 {item.season} 季{item.episodes ? <span className={on ? "opacity-70" : "text-faint"}> · {item.episodes}</span> : null}
          </motion.button>
        );
      })}
    </motion.div>
  );
}

function Row({ item, on, state, index, locked, onToggle }: { item: RenameItem; on: boolean; state?: RowState; index: number; locked: boolean; onToggle: () => void }) {
  const done = state?.status === "done";
  const tag = item.kind === "folder" ? "文件夹" : item.kind === "subtitle" ? "字幕" : item.kind === "extra" ? "附属"
    : item.action === "delete" ? "广告" : item.action === "unwrap" ? "多一层" : item.action === "up" ? "放错了季" : item.action === "spill" ? "拆开" : item.into ? "单独文件夹"
    : item.episode ? `S${String(item.season ?? 1).padStart(2, "0")}E${String(item.episode).padStart(2, "0")}` : "";
  const Icon = item.kind === "folder" || item.action === "unwrap" || item.action === "up" || item.action === "spill" ? FolderSimpleIcon : item.action === "delete" ? TrashIcon : item.kind === "subtitle" ? SubtitlesIcon : item.kind === "extra" ? FileIcon : FilmStripIcon;
  return (
    <motion.li
      initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
      transition={{ ...spring.soft, delay: Math.min(index, 14) * 0.03 }}
    >
      <button type="button" disabled={locked} onClick={onToggle} aria-pressed={on}
        className={`flex w-full items-start gap-3 py-3 text-left ${doable(item) ? "" : "opacity-55"}`}>
        <span className={`mt-0.5 grid size-[18px] shrink-0 place-items-center rounded-full transition-colors ${on || done ? "bg-accent text-accent-ink" : "hairline"}`}>
          <AnimatePresence>
            {(on || done) && (
              <motion.span initial={{ scale: 0.4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.4, opacity: 0 }} transition={spring.pop}>
                <CheckIcon size={11} weight="bold" />
              </motion.span>
            )}
          </AnimatePresence>
        </span>
        <span className="min-w-0 flex-1">
          {item.action ? (
            <>
              <span className={`block truncate text-[14px] font-medium ${done ? "text-faint line-through" : ""}`}>
                {item.action === "delete" ? "删除（整理撤销无法恢复）" : item.action === "spill" ? "拆开这个合集" : item.action === "up" ? "移回剧名文件夹" : "拆开这一层"}
              </span>
              <span className="mt-0.5 block truncate text-[12.5px] text-faint">
                {item.action === "delete" ? item.old : item.action === "spill" ? `里面的系列和电影移到上一层，和其他片并列` : item.action === "up" ? `「${item.old}」是另一季，移回剧名文件夹，和这一季并列` : `「${item.old}」里的内容移到上一层`}
              </span>
            </>
          ) : item.new ? (
            <span className="block [perspective:600px]">
              <motion.span key={done ? "done" : "plan"} title={item.into ? `${item.into} / ${item.new}` : item.new} className="block origin-bottom truncate text-[14px] font-medium"
                initial={done ? { rotateX: 90, opacity: 0 } : false} animate={{ rotateX: 0, opacity: 1 }} transition={spring.pop}>
                {item.into && <span className="text-muted">{item.into} / </span>}{item.new}
              </motion.span>
            </span>
          ) : (
            <span className="block truncate text-[14px]" title={item.old}>{item.old}</span>
          )}
          {item.new && (
            <span title={item.old} className={`mt-0.5 block truncate text-[12.5px] text-faint transition-opacity ${done ? "line-through opacity-60" : ""}`}>{item.old}</span>
          )}
          {item.matched_by && <span className="mt-0.5 block text-[12px] text-faint">{item.matched_by === "file" ? "按文件自身匹配" : "按所在剧集文件夹匹配，请核对"}</span>}
          {item.reason && (!item.new || item.reason === "version") && (
            <span className={`mt-0.5 block text-[12.5px] ${item.reason === "version" ? "text-muted" : "text-faint"}`}>
              {item.reason === "version" && item.size ? <span className="tabular font-medium text-ink">{formatBytes(item.size)} · </span> : null}{WHY[item.reason]}
            </span>
          )}
          {state?.status === "error" && (
            <motion.span className="mt-1 flex items-center gap-1 text-[12.5px] text-danger" initial={{ x: -6 }} animate={{ x: [6, -4, 2, 0] }} transition={{ duration: 0.4 }}>
              <WarningIcon size={13} />{state.message}
            </motion.span>
          )}
        </span>
        <span className="mt-0.5 flex shrink-0 items-center gap-1.5 text-[12.5px] text-muted">
          {state?.status === "busy" && <span className="loader-bars -my-2 scale-50" aria-label="正在改名"><i /><i /><i /><i /></span>}
          {tag && <span className="tabular rounded-[6px] bg-surface px-2 py-0.5 font-mono hairline">{tag}</span>}
          <Icon size={15} className="text-faint" />
        </span>
      </button>
    </motion.li>
  );
}

function PlanSkeleton({ compact = false }: { compact?: boolean }) {
  return (
    <div aria-label="正在向 TMDB 查询">
      <div className="flex items-center gap-4">
        <div className={`skeleton rounded-[10px] ${compact ? "h-[54px] w-[36px]" : "h-[84px] w-[56px]"}`} />
        <div className="flex-1 space-y-2"><div className="skeleton h-4 w-40 rounded-[6px]" /><div className="skeleton h-3 w-24 rounded-[6px]" /></div>
      </div>
      <div className="mt-6 space-y-4">
        {Array.from({ length: compact ? 2 : 5 }, (_, i) => (
          <div key={i} className="flex items-start gap-3">
            <div className="skeleton size-[18px] rounded-full" />
            <div className="flex-1 space-y-1.5"><div className="skeleton h-3.5 rounded-[6px]" style={{ width: `${70 - i * 7}%` }} /><div className="skeleton h-3 w-1/2 rounded-[6px]" /></div>
          </div>
        ))}
      </div>
    </div>
  );
}
