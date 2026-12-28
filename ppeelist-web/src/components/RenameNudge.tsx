import { syncLibrary } from "../lib/librarySync";
import { CheckCircleIcon, CircleNotchIcon, SparkleIcon, WarningCircleIcon, XIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { AUTO_STATE, needText, organize } from "../api/organize";
import { resources } from "../api/resources";
import { dirKey } from "../hooks/useDir";
import { kindOf } from "../lib/kind";
import { isInside } from "../lib/path";
import { can, isAdmin, isGuest, Perm } from "../lib/perm";
import type { Obj } from "../lib/types";
import { undoRun } from "../lib/undo";
import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { toast } from "../stores/toast";
import { useUi } from "../stores/ui";

/**
 * A folder 找资源 downloaded into, as the server's organizer sees it: still
 * downloading, being organized, organized just now (with undo), or left to a
 * person and why. Kept on the server, so any device sees the same. Folders
 * nobody organizes for the person (自动整理 turned off) get one tap to 整理.
 */
export function RenameNudge({ path, items }: { path: string; items: Obj[] }) {
  const client = useQueryClient();
  const me = useSession(state => state.me);
  const profileId = useProfiles(state => state.activeId);
  const [busy, setBusy] = useState(false);
  const userId = me?.id ?? 0;
  const blocked = me
    ? isGuest(me) || !!profileId || (!isAdmin(me) && !(can(me, Perm.Rename) && can(me, Perm.Move) && can(me, Perm.Remove)))
    : !!profileId;
  const enabled = path !== "/" && !blocked;
  const self = useQuery({ queryKey: ["organize", userId, path], queryFn: () => organize.pending(path), staleTime: 30_000, retry: false, enabled });
  const settings = useQuery({ queryKey: ["resources"], queryFn: resources.list, staleTime: 5 * 60_000, retry: false, enabled });
  const recent = useQuery({
    queryKey: ["organize-recent", userId],
    queryFn: organize.recent,
    retry: false,
    enabled,
    // Stop polling on error; otherwise follow active work closely.
    refetchInterval: q => (q.state.status === "error" ? false : q.state.data?.active.length ? 3000 : 15_000),
  });
  const mine = (p: string): boolean => p === path || isInside(path, p);
  const active = enabled ? recent.data?.active.find(a => mine(a.path)) : undefined;
  const doneNote = enabled ? recent.data?.items.find(n => mine(n.path) && n.done && Date.now() - Date.parse(n.at) < 30 * 60_000) : undefined;
  const issueNote = enabled && self.data?.self !== "done"
    ? recent.data?.items.find(n => mine(n.path) && !n.done && n.why !== "missing")
    : undefined;
  // Once the organizer is through, the folder's contents changed: show them as they are now.
  const was = useRef(active?.state);
  useEffect(() => {
    if (was.current && !active) {
      void client.invalidateQueries({ queryKey: dirKey(path) });
      void client.invalidateQueries({ queryKey: ["organize"] });
      void client.invalidateQueries({ queryKey: ["posters"] });
      void client.invalidateQueries({ queryKey: ["tgvio-inbox"] });
      void syncLibrary(client);
      void client.invalidateQueries({ queryKey: ["series"] });
    }
    was.current = active?.state;
  }, [active, client, path]);

  if (!enabled) return null;

  const box = "mb-6 flex flex-wrap items-center gap-3 rounded-[14px] px-4 py-3";
  const tinted = { boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--accent) 40%, transparent)" };
  const open = (): void => useUi.getState().openDialog({ kind: "tmdb-rename", targets: [{ path }] });

  if (active) {
    return (
      <div className={`${box} bg-accent-soft`} style={tinted} role="status" aria-live="polite">
        <CircleNotchIcon size={18} weight="bold" className="spin shrink-0 text-accent-text" />
        <p className="min-w-0 flex-1 text-[13.5px]">{AUTO_STATE[active.state]}</p>
      </div>
    );
  }
  if (doneNote) {
    const undo = async (): Promise<void> => {
      if (busy || !doneNote.batch) return;
      setBusy(true);
      try {
        await undoRun(doneNote.batch);
        await Promise.all([
          recent.refetch(),
          client.invalidateQueries({ queryKey: ["organize"] }),
          client.invalidateQueries({ queryKey: ["tgvio-inbox"] }),
        ]);
      } finally {
        setBusy(false);
      }
    };
    return (
      <div className={`${box} bg-surface hairline`} role="status">
        <CheckCircleIcon size={18} weight="fill" className="shrink-0 text-accent-text" />
        <p className="min-w-0 flex-1 text-[13.5px]">已自动整理好：名字改成了规范的，广告和多余的一层文件夹已去掉。</p>
        {doneNote.batch && (
          <button type="button" className="btn btn-line h-9 px-3.5 text-[13px]" disabled={busy} onClick={() => void undo()}>
            {busy ? "撤销中…" : "撤销"}
          </button>
        )}
      </div>
    );
  }
  if (issueNote) {
    return (
      <div className={`${box} bg-accent-soft`} style={tinted} role="status">
        <WarningCircleIcon size={18} weight="fill" className="shrink-0 text-accent-text" />
        <p className="min-w-0 flex-1 text-[13.5px]">自动整理没做完：{needText(issueNote)}。</p>
        <button type="button" className="btn btn-primary h-9 px-3.5 text-[13px]" onClick={open}>整理</button>
      </div>
    );
  }
  if (self.data?.self !== "pending") return null;
  const arrived = items.some(item => item.is_dir || kindOf(item) === "video");
  if (settings.data?.auto_organize !== false) {
    // Waiting for the organizer's next look (a few seconds).
    return (
      <div className={`${box} bg-accent-soft`} style={tinted} role="status" aria-live="polite">
        <CircleNotchIcon size={18} weight="bold" className="spin shrink-0 text-accent-text" />
        <p className="min-w-0 flex-1 text-[13.5px]">{arrived ? "马上自动整理……" : AUTO_STATE.downloading}</p>
      </div>
    );
  }
  if (!arrived) return null;
  const dismiss = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await organize.mark([path], false);
      await Promise.all([
        client.invalidateQueries({ queryKey: ["organize"] }),
        client.invalidateQueries({ queryKey: ["organize-recent"] }),
        client.invalidateQueries({ queryKey: ["tgvio-inbox"] }),
      ]);
    } catch (error) {
      toast.error("没能更新整理状态", error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`${box} bg-accent-soft`} style={tinted}>
      <SparkleIcon size={18} weight="fill" className="shrink-0 text-accent-text" />
      <p className="min-w-0 flex-1 text-[13.5px]">这里还没整理好：名字、广告文件、多余的文件夹。现在整理吗？</p>
      <button type="button" className="btn btn-primary h-9 px-3.5 text-[13px]" onClick={open}>整理</button>
      <button type="button" className="icon-btn size-8" disabled={busy} aria-label="不用了" title="不用整理，不再提示" onClick={() => void dismiss()}><XIcon size={14} /></button>
    </div>
  );
}
