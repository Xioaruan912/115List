import { create } from "zustand";
import { ApiError, getProfileHeaders, getToken, post } from "../lib/api";
import { basename, join, parent } from "../lib/path";
import { stagedAbort, stagedList, upload, UploadError, type StagedSnapshot, type UploadProgress, type UploadTask } from "../lib/upload";

export type JobState = "queued" | "running" | "server" | "accepted" | "uncertain" | "done" | "error" | "canceled";

export const isTerminalUploadTask = (state?: number): boolean => state === 2 || state === 4 || state === 7;

export interface UploadJob {
  id: number;
  name: string; // relative path inside the drop, e.g. "album/01.jpg"
  dir: string; // destination directory the drop landed in
  size: number;
  sent: number;
  phase: UploadProgress["phase"];
  storage: number;
  rate: number; // bytes per second, smoothed
  state: JobState;
  error: string;
  exists: boolean; // failed because the name is taken: offer overwrite
  task?: UploadTask;
  stagedId?: string;
  retryBlocked?: boolean;
}

/** One local representation per actual task ID, or per exact staged record. */
export function localUploadRows(jobs: readonly UploadJob[], staged: readonly StagedSnapshot[]) {
  const ids = new Set<string>();
  const stagedIds = new Set<string>();
  const seenStaged = new Set<string>();
  const visibleJobs = [...jobs].reverse().filter(job => {
    const id = job.task?.id;
    if (id && ids.has(id)) return false;
    if (!id && job.stagedId && !job.retryBlocked && (job.state === "error" || job.state === "canceled") &&
        staged.some(item => item.upload_id === job.stagedId)) return false;
    if (id) ids.add(id);
    if (job.stagedId) stagedIds.add(job.stagedId);
    return true;
  });
  const visibleStaged = staged.filter(item => {
    const id = item.task?.id;
    if (seenStaged.has(item.upload_id) || (id ? ids.has(id) : stagedIds.has(item.upload_id))) return false;
    seenStaged.add(item.upload_id);
    if (id) ids.add(id);
    return true;
  });
  return { jobs: visibleJobs, staged: visibleStaged };
}

interface Entry { file: File; overwrite: boolean; resumeId?: string; controller?: AbortController }

interface UploadState {
  jobs: UploadJob[];
  multipart: boolean;
  add: (dir: string, files: { file: File; name: string }[]) => void;
  cancel: (id: number) => void;
  retry: (id: number, overwrite?: boolean) => void;
  clearFinished: () => void;
  /** Staged uploads left unfinished, possibly by an earlier visit or another device. */
  resumable: StagedSnapshot[];
  stagedRead: "idle" | "pending" | "ready" | "error";
  stagedError: string;
  discardErrors: Record<string, string>;
  discarding: ReadonlySet<string>;
  loadResumable: () => Promise<void>;
  resume: (snapshot: StagedSnapshot, file: File) => "started" | "mismatch" | "unavailable";
  discard: (id: string) => Promise<boolean>;
  syncServerTasks: (tasks: readonly UploadTask[]) => void;
}

const CONCURRENCY = 2;
const entries = new Map<number, Entry>();
let nextId = 1;
let finished: (dir: string) => void = () => undefined;
const identity = () => JSON.stringify([getToken(), getProfileHeaders()]);

export function onUploadFinished(handler: (dir: string) => void): void {
  finished = handler;
}

export const useUploads = create<UploadState>((set, getState) => {
  let owner = identity();
  let version = 0;
  let pendingRead: Promise<void> | undefined;
  let readController: AbortController | undefined;
  const checkOwner = () => {
    const current = identity();
    if (owner !== current) {
      owner = current;
      version++;
      readController?.abort();
      readController = undefined;
      pendingRead = undefined;
      for (const entry of entries.values()) entry.controller?.abort();
      entries.clear();
      set({ jobs: [], resumable: [], stagedRead: "idle", stagedError: "", discardErrors: {}, discarding: new Set() });
    }
    return current;
  };

  const patch = (id: number, change: Partial<UploadJob>): void =>
    set(state => ({ jobs: state.jobs.map(job => job.id === id ? { ...job, ...change } : job) }));

  const liveLocal = (job: UploadJob) => job.state === "running" || job.state === "queued";
  const hasLiveJob = (item: StagedSnapshot) => getState().jobs.some(job => liveLocal(job) && job.stagedId === item.upload_id);
  const useTask = (job: UploadJob, task: UploadTask): void => {
    const state: JobState = task.state === 2 ? "done" : "server";
    // Never infer success from disappearance; use an explicit report for this ID.
    if (job.state === "done" && task.state !== 2) return;
    if (job.state !== state || job.task?.id !== task.id || job.task.state !== task.state ||
        job.task.progress !== task.progress || job.task.error !== task.error) {
      patch(job.id, { state, task, sent: job.size, rate: 0 });
      if (state === "done" && job.state !== "done") finished(job.dir);
      if (task.id && job.task?.id !== task.id && !isTerminalUploadTask(task.state)) {
        void followTask(job.id, task.id, owner);
      }
    }
  };

  // The transfers panel may never open. Follow only this session's receipts,
  // limiting parallel status reads independently of file transfers.
  const waiting: Array<() => void> = [];
  let reading = 0;
  async function followTask(id: number, tid: string, actor: string): Promise<void> {
    let failures = 0;
    for (let delay = 600; ; delay = Math.min(delay * 2, 10000)) {
      await new Promise<void>(resolve => setTimeout(resolve, delay));
      if (reading >= CONCURRENCY) await new Promise<void>(resolve => waiting.push(resolve));
      else reading++;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        if (actor !== owner || actor !== identity()) return;
        const job = getState().jobs.find(item => item.id === id);
        if (job?.state !== "server" || job.task?.id !== tid || isTerminalUploadTask(job.task.state)) return;
        const task = await post<UploadTask>("/task/upload/info", undefined, { tid }, controller.signal);
        if (actor !== owner || actor !== identity() || task?.id !== tid) return;
        failures = 0;
        // The panel may have applied a newer snapshot while this read was in flight.
        if (!getState().jobs.includes(job)) continue;
        useTask(job, task);
        if (isTerminalUploadTask(task.state)) return;
      } catch (error) {
        if ((error instanceof ApiError && error.code < 500) || ++failures >= 3) {
          // Missing receipts never imply success. Release this session's local
          // slot so a deliberate re-selection can use normal conflict checks.
          if (actor === identity() && actor === owner && error instanceof ApiError && error.code === 404) {
            const current = getState().jobs.find(item => item.id === id);
            if (current?.state === "server" && current.task?.id === tid && !isTerminalUploadTask(current.task.state))
              patch(id, { state: "uncertain" });
          }
          return;
        }
      } finally {
        clearTimeout(timeout);
        const next = waiting.shift();
        if (next) next();
        else reading--;
      }
    }
  }

  const pump = (): void => {
    const { jobs } = getState();
    let running = jobs.filter(job => job.state === "running").length;
    for (const job of jobs) {
      if (running >= CONCURRENCY) break;
      if (job.state !== "queued") continue;
      running++;
      void run(job);
    }
  };

  const run = async (job: UploadJob): Promise<void> => {
    const entry = entries.get(job.id);
    if (!entry) return;
    const startedBy = owner;
    const controller = new AbortController();
    entry.controller = controller;
    patch(job.id, { state: "running", error: "", exists: false, retryBlocked: false, sent: 0, storage: 0, rate: 0, phase: "sending" });
    let lastAt = performance.now();
    let lastSent = 0;
    let lastPaint = 0;
    try {
      const receipt = await upload({
        path: join(job.dir, job.name),
        file: entry.file,
        overwrite: entry.overwrite,
        multipart: getState().multipart,
        resumeId: entry.resumeId,
        onStaged: stagedId => {
          if (identity() !== startedBy) { controller.abort(); return; }
          patch(job.id, { stagedId });
        },
        signal: controller.signal,
        onProgress: progress => {
          if (identity() !== startedBy) { controller.abort(); return; }
          const now = performance.now();
          if (now - lastPaint < 120 && progress.sent < progress.total) return;
          lastPaint = now;
          const elapsed = (now - lastAt) / 1000;
          const current = elapsed > 0.25 ? (progress.sent - lastSent) / elapsed : undefined;
          if (current !== undefined) { lastAt = now; lastSent = progress.sent; }
          set(state => ({
            jobs: state.jobs.map(item => item.id !== job.id ? item : {
              ...item,
              sent: progress.sent,
              phase: progress.phase,
              storage: progress.storage ?? item.storage,
              rate: current === undefined ? item.rate : item.rate ? item.rate * 0.6 + current * 0.4 : current,
            }),
          }));
        },
      });
      if (identity() !== startedBy) return;
      if (receipt.kind === "task") useTask(job, receipt.task);
      else {
        patch(job.id, { state: receipt.kind === "complete" ? "done" : receipt.kind, ...(receipt.kind !== "uncertain" ? { sent: job.size } : {}), rate: 0 });
        if (receipt.kind === "complete") finished(job.dir);
      }
      entries.delete(job.id);
    } catch (error) {
      if (identity() !== startedBy) return;
      controller.abort(); // stop any sibling chunk requests before offering manual retry
      if (error instanceof DOMException && error.name === "AbortError") {
        patch(job.id, { state: "uncertain", rate: 0, error: "本地已停止，尚未确认服务器状态" });
        entries.delete(job.id);
      } else {
        const message = error instanceof Error ? error.message : String(error);
        const retryBlocked = !!entry.resumeId && error instanceof UploadError && (error.code === 404 || error.code === 409);
        patch(job.id, {
          state: "error",
          rate: 0,
          error: message,
          exists: error instanceof UploadError && /exist/i.test(message),
          retryBlocked,
        });
        if (retryBlocked) entries.delete(job.id);
      }
    } finally {
      if (identity() === startedBy) {
        pump();
        void getState().loadResumable();
      }
    }
  };

  return {
    jobs: [],
    multipart: true,
    add(dir, files) {
      checkOwner();
      const occupied = new Set([
        ...getState().jobs.filter(job => liveLocal(job) || (job.state === "server" && !isTerminalUploadTask(job.task?.state))).map(job => join(job.dir, job.name)),
        ...getState().resumable.filter(item => item.task?.id && !isTerminalUploadTask(item.task.state)).map(item => item.path),
      ]);
      const added: UploadJob[] = files.flatMap(({ file, name }) => {
        const path = join(dir, name);
        if (occupied.has(path)) return [];
        occupied.add(path);
        const id = nextId++;
        entries.set(id, { file, overwrite: false });
        return [{ id, name, dir, size: file.size, sent: 0, phase: "sending", storage: 0, rate: 0, state: "queued", error: "", exists: false }];
      });
      set(state => ({ jobs: [...state.jobs, ...added] }));
      pump();
    },
    cancel(id) {
      checkOwner();
      const entry = entries.get(id);
      const job = getState().jobs.find(item => item.id === id);
      if (job?.state === "queued") patch(id, { state: "canceled" });
      if (job?.state === "running") entry?.controller?.abort();
    },
    retry(id, overwrite) {
      checkOwner();
      const entry = entries.get(id);
      const job = getState().jobs.find(item => item.id === id);
      if (!entry || !job || (job.state !== "canceled" && job.state !== "error") || (job.exists && overwrite !== true)) return;
      if (overwrite !== undefined) entry.overwrite = overwrite;
      patch(id, { state: "queued", error: "", exists: false });
      pump();
    },
    resumable: [],
    stagedRead: "idle",
    stagedError: "",
    discardErrors: {},
    discarding: new Set(),
    loadResumable() {
      const startedBy = checkOwner();
      if (pendingRead) return pendingRead;
      const revision = version;
      readController = new AbortController();
      const signal = readController.signal;
      if (getState().stagedRead === "idle") set({ stagedRead: "pending" });
      const read = stagedList(signal).then(list => {
        if (startedBy !== identity() || revision !== version) return;
        set({ resumable: list, stagedRead: "ready", stagedError: "", discardErrors: {} });
        // A lost completion response can be identified by the exact staged ID,
        // then joined by task ID for subsequent server status reads.
        for (const job of getState().jobs) {
          if (job.state !== "accepted" && job.state !== "uncertain") continue;
          const task = list.find(item => item.upload_id === job.stagedId)?.task;
          if (task?.id) useTask(job, task);
        }
      }).catch(error => {
        if (startedBy !== identity() || revision !== version) return;
        set({ stagedRead: "error", stagedError: error instanceof Error ? error.message : String(error) });
      }).finally(() => {
        if (pendingRead === read) { pendingRead = undefined; readController = undefined; }
      });
      pendingRead = read;
      return read;
    },
    resume(snapshot, file) {
      checkOwner();
      if (file.name !== snapshot.name || file.size !== snapshot.size || (snapshot.modified && file.lastModified !== snapshot.modified)) return "mismatch";
      const current = getState().resumable.find(item => item.upload_id === snapshot.upload_id);
      if (!current || getState().stagedRead !== "ready" || current.task?.id ||
          getState().discarding.has(snapshot.upload_id) || hasLiveJob(snapshot)) return "unavailable";
      const id = nextId++;
      entries.set(id, { file, overwrite: false, resumeId: snapshot.upload_id });
      const job: UploadJob = { id, name: basename(snapshot.path), dir: parent(snapshot.path), size: file.size, sent: snapshot.received_bytes, phase: "sending", storage: 0, rate: 0, state: "queued", error: "", exists: false, stagedId: snapshot.upload_id };
      set(state => ({ jobs: [...state.jobs, job] }));
      pump();
      return "started";
    },
    async discard(id) {
      const startedBy = checkOwner();
      const item = getState().resumable.find(item => item.upload_id === id);
      if (!item || getState().stagedRead !== "ready" || getState().discarding.has(id) ||
          hasLiveJob(item) || (item.task?.id && (!isTerminalUploadTask(item.task.state) || item.task.state === 2))) return false;
      set(state => ({ discarding: new Set([...state.discarding, id]), discardErrors: { ...state.discardErrors, [id]: "" } }));
      try {
        await stagedAbort(id);
        if (identity() !== startedBy) return false;
        version++;
        readController?.abort();
        pendingRead = undefined;
        set(state => ({ resumable: state.resumable.filter(item => item.upload_id !== id) }));
        return true;
      } catch (error) {
        if (identity() !== startedBy) return false;
        set(state => ({ discardErrors: { ...state.discardErrors, [id]: error instanceof UploadError && error.code === 409
          ? "服务器拒绝放弃，可能仍在处理。已保留记录，请刷新核对。"
          : "没有确认放弃成功。已保留记录，请刷新核对。" } }));
        return false;
      } finally {
        if (identity() === startedBy) set(state => ({ discarding: new Set([...state.discarding].filter(value => value !== id)) }));
      }
    },
    syncServerTasks(tasks) {
      checkOwner();
      const byId = new Map(tasks.map(task => [task.id, task]));
      for (const job of getState().jobs) {
        const task = job.task && byId.get(job.task.id);
        if (task) useTask(job, task);
      }
      const staged = getState().resumable;
      const changed = staged.map(item => {
        const live = item.task && byId.get(item.task.id);
        return live && (live.state !== item.task?.state || live.progress !== item.task?.progress || live.error !== item.task?.error)
          ? { ...item, task: live } : item;
      });
      if (changed.some((item, index) => item !== staged[index])) set({ resumable: changed });
    },
    clearFinished() {
      checkOwner();
      set(state => ({ jobs: state.jobs.filter(job => {
        // Local history only. Failed jobs retain the diagnostic and their file
        // handle for a deliberate retry.
        const keep = job.state !== "done";
        if (!keep) entries.delete(job.id);
        return keep;
      }) }));
    },
  };
});
