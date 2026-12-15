import { ArrowsClockwiseIcon, CheckIcon, FolderOpenIcon, FunnelSimpleIcon, MagnifyingGlassIcon, TrashIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useLocation } from "wouter";
import { follow, type Follow as FollowEntry } from "../../api/follow";
import { formatDate } from "../../lib/format";
import { seasonNumeral } from "../../lib/magnets";
import { basename, encodePath, parent } from "../../lib/path";
import { toast } from "../../stores/toast";
import { useUi } from "../../stores/ui";

const day = (at: number): string => {
  const d = new Date(at * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export default function Follow() {
  const [, navigate] = useLocation();
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["follow"], queryFn: follow.list, staleTime: 30_000 });
  const [busy, setBusy] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draftQuery, setDraftQuery] = useState("");
  const [draftFilter, setDraftFilter] = useState("");
  const items = query.data?.items ?? [];

  const check = async (): Promise<void> => {
    setBusy("check");
    try {
      const r = await follow.check();
      if (r.parts.length) toast.success("已触发追更", r.parts.join("、"));
      else toast.info("没有新集", "多源搜索暂未发现库里缺少的新集");
      await client.invalidateQueries({ queryKey: ["follow"] });
    } catch (e) {
      toast.error("检查失败", e);
    } finally { setBusy(""); }
  };

  const openEdit = (item: FollowEntry): void => {
    if (editing === item.path) {
      setEditing(null);
      return;
    }
    setEditing(item.path);
    setDraftQuery(item.query || item.title);
    setDraftFilter(item.filter ?? "");
  };

  const saveEdit = async (path: string): Promise<void> => {
    setBusy(`edit:${path}`);
    try {
      await follow.update(path, { query: draftQuery.trim(), filter: draftFilter.trim() });
      await client.invalidateQueries({ queryKey: ["follow"] });
      setEditing(null);
      toast.success("追番规则已更新");
    } catch (e) {
      toast.error("保存失败", e);
    } finally {
      setBusy("");
    }
  };

  const remove = async (path: string, title: string): Promise<void> => {
    setBusy(path);
    try {
      await follow.remove(path);
      await client.invalidateQueries({ queryKey: ["follow"] });
      toast.success("已取消追番", title);
    } catch (e) {
      toast.error("取消失败", e);
    } finally { setBusy(""); }
  };

  return (
    <div className="space-y-4">
      <section className="panel p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold">追番</h2>
            <p className="mt-1 max-w-[70ch] text-[13px] leading-relaxed text-muted">
              在剧集页点「追番」加入这里。服务端每 6 小时自动执行多源巡检，优先 115 秒存直达季目录，无秒存时自动走 Mikan / 动漫花园 / Knaben / Nyaa 磁力离线并整理命名。
            </p>
          </div>
          <button className="btn btn-line h-10 px-3" disabled={!!busy || items.length === 0} onClick={check}>
            <ArrowsClockwiseIcon size={15} className={busy === "check" ? "animate-spin" : ""} />立即检查
          </button>
        </div>
      </section>

      {items.length === 0 ? (
        <section className="panel p-5 text-[13px] text-muted">还没有追的季。打开一部剧的季页面，点「追番」即可。</section>
      ) : (
        <section className="panel divide-y divide-line">
          {items.map(item => {
            const isMulti = !item.site || item.site === "multi";
            const isEditing = editing === item.path;
            return (
              <div key={item.path} className="p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-[14px] font-medium">{item.title}{item.season > 0 ? ` 第 ${item.season} 季` : ""}</p>
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${isMulti ? "bg-accent-soft text-accent-text" : "text-muted hairline"}`}>
                        {isMulti ? "多源直搜" : item.site}
                      </span>
                      {item.filter && (
                        <span className="rounded-full px-2 py-0.5 text-[11px] text-muted hairline">筛选: {item.filter}</span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-[12px] text-muted">{item.path}</p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] text-faint tabular">
                      <span>搜索词：{item.query || item.title}</span>
                      <span>加入于 {day(item.at)}</span>
                      {item.last_checked ? <span>上次检查：{formatDate(item.last_checked * 1000)}</span> : <span>尚未巡检</span>}
                    </p>
                    {item.last_added && item.last_added.length > 0 && (
                      <p className="mt-1 text-[12px] text-accent-text">最近命中：{item.last_added.join("、")}</p>
                    )}
                    {item.last_error && (
                      <p className="mt-1 inline-flex items-center gap-1 text-[12px] text-danger">
                        <WarningCircleIcon size={13} weight="fill" />{item.last_error}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button className={`btn btn-ghost h-9 px-2.5 text-[13px] ${isEditing ? "text-accent-text" : ""}`} onClick={() => openEdit(item)}>
                      <FunnelSimpleIcon size={15} />规则
                    </button>
                    <button className="btn btn-ghost h-9 px-2.5 text-[13px] text-accent-text" onClick={() => useUi.getState().openDialog({
                      kind: "resources",
                      query: item.season > 0 ? `${item.query || item.title} 第${seasonNumeral(item.season)}季` : (item.query || item.title),
                      base: parent(item.path),
                      folder: basename(item.path),
                    })}>
                      <MagnifyingGlassIcon size={15} />找资源
                    </button>
                    <button className="btn btn-ghost h-9 px-2.5 text-[13px]" onClick={() => navigate(encodePath(item.path))}>
                      <FolderOpenIcon size={15} />打开
                    </button>
                    <button className="btn btn-ghost h-9 px-2.5 text-[13px] text-danger" disabled={!!busy} onClick={() => void remove(item.path, item.title)}>
                      <TrashIcon size={15} />取消
                    </button>
                  </div>
                </div>

                {isEditing && (
                  <div className="mt-3 grid gap-3 rounded-[12px] bg-[var(--hover)] p-3 sm:grid-cols-2">
                    <label className="block">
                      <span className="text-[11.5px] text-muted">搜索关键词</span>
                      <input className="field mt-1 h-9 text-[13px]" value={draftQuery} onChange={e => setDraftQuery(e.target.value)} placeholder="如：葬送的芙莉莲" />
                    </label>
                    <label className="block">
                      <span className="text-[11.5px] text-muted">必含筛选词（空格分隔，留空不限）</span>
                      <input className="field mt-1 h-9 text-[13px]" value={draftFilter} onChange={e => setDraftFilter(e.target.value)} placeholder="如：1080p 简日 或 LoliHouse" />
                    </label>
                    <div className="flex justify-end gap-2 sm:col-span-2">
                      <button type="button" className="btn btn-ghost h-8 px-3 text-[12.5px]" onClick={() => setEditing(null)}>取消</button>
                      <button type="button" className="btn btn-primary h-8 px-3 text-[12.5px]" disabled={busy === `edit:${item.path}`} onClick={() => void saveEdit(item.path)}>
                        <CheckIcon size={14} weight="bold" />保存规则
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
}
