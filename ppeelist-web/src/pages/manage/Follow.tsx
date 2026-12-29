import { Completion } from "./Completion";
import {
  ArrowsClockwiseIcon,
  CheckIcon,
  FolderOpenIcon,
  FunnelSimpleIcon,
  MagnifyingGlassIcon,
  TrashIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { follow, type Follow as FollowEntry } from "../../api/follow";
import { formatDate } from "../../lib/format";
import { seasonNumeral, seasonOfTitle } from "../../lib/magnets";
import { basename, encodePath, parent } from "../../lib/path";
import { toast } from "../../stores/toast";
import { Sheet } from "../../components/Sheet";
import { BellRingingIcon } from "@phosphor-icons/react";
import { PageHeader } from "./Form";
import { Records, RecordRow, ConfirmAction } from "./Records";
import { useUi } from "../../stores/ui";

const day = (at: number): string => {
  const d = new Date(at * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

import { useProfiles } from "../../stores/profiles";
import { useSession } from "../../stores/session";

export default function Follow() {
  const [, navigate] = useLocation();
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["follow", useSession(s => s.me?.id), useProfiles(s => s.activeId)], queryFn: follow.list, staleTime: 30_000 });
  const [busy, setBusy] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [target, setTarget] = useState<FollowEntry | null>(null);
  const [draftQuery, setDraftQuery] = useState("");
  const [draftFilter, setDraftFilter] = useState("");
  const items = query.data?.items ?? [];

  const check = async (): Promise<void> => {
    setBusy("check");
    try {
      const r = await follow.check();
      if (r.parts?.length) toast.success("已触发追更", r.parts.join("、"));
      else toast.info("没有新集", "多源搜索暂未发现库里缺少的新集");
      await client.invalidateQueries({ queryKey: ["follow"] });
      void client.invalidateQueries({ queryKey: ["admin", "completion"] });
      void client.invalidateQueries({ queryKey: ["tgvio-inbox"] });
    } catch (e) {
      toast.error("检查失败", e);
    } finally {
      setBusy("");
    }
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
      void client.invalidateQueries({ queryKey: ["admin", "completion"] });
      void client.invalidateQueries({ queryKey: ["tgvio-inbox"] });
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
      void client.invalidateQueries({ queryKey: ["admin", "completion"] });
      void client.invalidateQueries({ queryKey: ["tgvio-inbox"] });
      setTarget(null);
      toast.success("已取消追番", title);
    } catch (e) {
      toast.error("取消失败", e);
    } finally {
      setBusy("");
    }
  };

  const selected = items.find((item) => item.path === editing) ?? null;
  const lastSelectedRef = useRef<FollowEntry | null>(null);
  if (selected) lastSelectedRef.current = selected;
  const shownSelected = selected ?? lastSelectedRef.current;
  const lastTargetRef = useRef<FollowEntry | null>(null);
  if (target) lastTargetRef.current = target;
  const shownTarget = target ?? lastTargetRef.current;
  const name = (item: FollowEntry) => item.title + (item.season > 0 ? " · 第 " + item.season + " 季" : "");
  return (
    <div className="records-page">
      <PageHeader title="追番" detail="每 6 小时检查订阅">
        <button type="button" className="btn btn-line" disabled={!!busy || !items.length} onClick={check}>
          <ArrowsClockwiseIcon size={17} className={busy === "check" ? "spin" : ""} />
          {busy === "check" ? "检查中…" : "检查订阅"}
        </button>
      </PageHeader>
      <Completion />
      <Records
        items={items}
        query={query}
        placeholder="搜索剧名、目录或关键词"
        search={(item) => [name(item), item.original, item.path, item.query, item.filter].join(" ")}
        filters={[
          ["有新集", (item) => !!item.last_added?.length],
          ["异常", (item) => !!item.last_error],
        ]}
        empty={
          <>
            在剧集的季页面点「追番」即可订阅。
            <Link href="/@library" className="btn btn-line">
              前往片库
            </Link>
          </>
        }
      >
        {(rows) => (
          <ul className="records-list">
            {rows.map((item) => (
              <RecordRow
                key={item.path}
                icon={BellRingingIcon}
                name={name(item)}
                highlight={!!item.last_added?.length && !item.last_error}
                detail={item.last_checked ? formatDate(item.last_checked * 1000) + " 检查" : undefined}
                actions={
                  <>
                    <button
                      type="button"
                      className="btn btn-ghost records-wide"
                      disabled={!!busy}
                      onClick={() => openEdit(item)}
                    >
                      <FunnelSimpleIcon size={16} />
                      规则
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => {
                        const baseQuery = item.query || item.title;
                        useUi
                          .getState()
                          .openDialog({
                            kind: "resources",
                            query:
                              item.season > 0 && !seasonOfTitle(baseQuery)
                                ? baseQuery + " 第" + seasonNumeral(item.season) + "季"
                                : baseQuery,
                            base: parent(item.path),
                            folder: basename(item.path),
                          });
                      }}
                    >
                      <MagnifyingGlassIcon size={16} />
                      找资源
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={"打开目录 " + name(item)}
                      title="打开目录"
                      onClick={() => navigate(encodePath(item.path))}
                    >
                      <FolderOpenIcon size={19} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn hover:text-danger"
                      aria-label={"取消追番 " + name(item)}
                      title="取消追番"
                      disabled={!!busy}
                      onClick={() => setTarget(item)}
                    >
                      <TrashIcon size={18} />
                    </button>
                  </>
                }
              >
                {item.last_error ? (
                  <span className="text-danger">
                    <WarningCircleIcon size={16} weight="fill" className="mr-1 inline" />
                    {item.last_error}
                  </span>
                ) : item.last_added?.length ? (
                  <span className="records-good">{item.last_added.join("、")}</span>
                ) : item.last_checked ? (
                  "暂无新集"
                ) : (
                  "尚未检查"
                )}
              </RecordRow>
            ))}
          </ul>
        )}
      </Records>
      {shownSelected && (
        <Sheet
          open={!!selected}
          onClose={() => setEditing(null)}
          title={"追番规则 · " + name(shownSelected)}
          width={540}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setEditing(null)}>
                取消
              </button>
              <button className="btn btn-primary" disabled={!!busy} onClick={() => void saveEdit(shownSelected.path)}>
                <CheckIcon size={16} />
                保存规则
              </button>
            </>
          }
        >
          <div className="records-editor">
            <div className="text-muted">
              {shownSelected.path}
              <p className="mt-1 text-sm">
                {!shownSelected.site || shownSelected.site === "multi" ? "多源直搜" : shownSelected.site} · {day(shownSelected.at)} 加入
              </p>
            </div>
            <label>
              <span className="label">搜索关键词</span>
              <input
                className="field"
                value={draftQuery}
                onChange={(e) => setDraftQuery(e.target.value)}
                placeholder={shownSelected.title}
              />
            </label>
            <label>
              <span className="label">必含筛选词（空格分隔）</span>
              <input
                className="field"
                value={draftFilter}
                onChange={(e) => setDraftFilter(e.target.value)}
                placeholder="留空不限"
              />
            </label>
          </div>
        </Sheet>
      )}
      {shownTarget && (
        <ConfirmAction
          open={!!target}
          title="取消追番？"
          action="确认取消追番"
          onClose={() => setTarget(null)}
          onConfirm={() => remove(shownTarget.path, shownTarget.title)}
        >
          将停止自动追更「{name(shownTarget)}」，已入库的文件会保留。<p className="mt-2 text-muted">{shownTarget.path}</p>
        </ConfirmAction>
      )}
    </div>
  );
}
