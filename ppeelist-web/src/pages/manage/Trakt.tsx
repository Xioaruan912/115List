import {
  LinkSimpleIcon,
  ArrowsClockwiseIcon,
  KeyIcon,
  CopyIcon,
  ArrowUpIcon,
  ArrowDownIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { trakt as api } from "../../api/trakt";
import { copyText } from "../../lib/links";
import { PageHeader } from "./Form";
import { Row, Panel, Help } from "./Sections";
import { ConfirmAction } from "./Records";
import { ErrorState } from "../../components/ErrorState";
import { toast } from "../../stores/toast";

const day = (sec?: number): string => {
  if (!sec) return "";
  const d = new Date(sec * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const dateTime = (sec?: number): string => {
  if (!sec) return "";
  const d = new Date(sec * 1000);
  return `${day(sec)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

export default function Trakt() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["trakt"], queryFn: api.get, staleTime: 30_000 });
  const [id, setId] = useState("");
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState<"push" | "pull" | "both" | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [syncResult, setSyncResult] = useState("");
  useEffect(() => {
    if (query.data?.client_id) setId(query.data.client_id);
  }, [query.data?.client_id]);
  const status = query.data;
  const connected = !!status?.connected;

  const save = async (): Promise<void> => {
    if (!id.trim()) {
      toast.error("先填 Client ID");
      return;
    }
    setBusy(true);
    try {
      await api.setId(id.trim());
      setSyncResult("");
      await query.refetch();
      toast.success("已保存 Client ID");
    } catch (e) {
      toast.error("保存失败", e);
    } finally {
      setBusy(false);
    }
  };

  const connect = async (): Promise<void> => {
    setBusy(true);
    try {
      const { url } = await api.connect();
      window.location.href = url;
    } catch (e) {
      toast.error("连接失败", e);
      setBusy(false);
    }
  };

  const sync = async (direction: "push" | "pull" | "both"): Promise<void> => {
    if (syncing || busy) return;
    setSyncResult("");
    setSyncing(direction);
    try {
      const r = await api.sync(direction);
      const hasTotals = (r.total_movies ?? 0) > 0 || (r.total_episodes ?? 0) > 0 || (r.total_in_progress ?? 0) > 0;
      const pullText = hasTotals
        ? `本库已对齐：电影 ${r.total_movies ?? 0} 部、剧集 ${r.total_episodes ?? 0} 集、进行中 ${r.total_in_progress ?? 0} 个${(r.marked ?? 0) + (r.in_progress ?? 0) > 0 ? `（本次新增 ${(r.marked ?? 0) + (r.in_progress ?? 0)} 个）` : ""}`
        : `已从 Trakt 同步 ${r.marked ?? 0} 个已看、${r.in_progress ?? 0} 个进行中（电影 ${r.movies ?? 0} 部）`;
      setSyncResult(
        direction === "push"
          ? `已推送：电影 ${r.movies ?? 0} 部、剧集 ${r.episodes ?? 0} 集（${r.shows ?? 0} 部剧）`
          : direction === "both"
            ? `已推送电影 ${r.movies ?? 0} 部、剧集 ${r.episodes ?? 0} 集；${pullText}`
            : pullText,
      );
      await query.refetch();
      if (direction !== "push") void client.invalidateQueries({ queryKey: ["library"] });
      toast.success("同步完成");
    } catch (e) {
      // Only display the safe stage summary, never provider URLs or credentials.
      const partial = direction === "both" && e instanceof Error
        ? e.message.match(/^已推送电影 [0-9]+ 部、剧集 [0-9]+ 集，拉取失败，请单独重试拉取/)?.[0]
        : undefined;
      setSyncResult(partial ?? "本次同步失败");
      if (partial) toast.info("推送已完成，拉取失败", "请单独重试拉取");
      else toast.error("同步失败", e);
    } finally {
      setSyncing(null);
    }
  };

  const toggleAutoSync = async (): Promise<void> => {
    const next = !(status?.auto_sync ?? true);
    setBusy(true);
    try {
      await api.setAutoSync(next);
      await query.refetch();
      toast.success(next ? "已开启自动同步" : "已关闭自动同步");
    } catch (e) {
      toast.error("设置失败", e);
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async (): Promise<void> => {
    setBusy(true);
    try {
      await api.disconnect();
      setConfirm(false);
      setSyncResult("");
      await query.refetch();
      toast.success("已断开 Trakt");
    } catch (e) {
      toast.error("断开失败", e);
    } finally {
      setBusy(false);
    }
  };

  const locked = busy || !!syncing;
  const changed = id.trim() !== (status?.client_id ?? "");
  return (
    <div className="records-page">
      <PageHeader title="Trakt" />
      {query.isError ? (
        <ErrorState className="overflow-x-clip" error={query.error} onRetry={() => query.refetch()} />
      ) : !status ? (
        <div role="status" aria-label="读取中" className="skeleton h-44 rounded-2xl" />
      ) : (
        <div className="manage-stack">
          <div className="records-list">
            <Row
              title={connected ? "已连接 Trakt" : "尚未连接"}
              status={connected && status.expires_at ? "令牌有效期至 " + day(status.expires_at) : undefined}
              hint="连接后同步播放记录，播放到 80% 时标为已看。"
            >
              {connected ? (
                <button className="btn btn-line" disabled={locked} onClick={() => setConfirm(true)}>
                  断开连接
                </button>
              ) : (
                <button
                  className="btn btn-primary"
                  disabled={locked || changed || !status.client_id}
                  onClick={connect}
                >
                  <LinkSimpleIcon size={16} />
                  连接 Trakt
                </button>
              )}
            </Row>
          </div>
          <Panel title="应用配置" icon={KeyIcon} fold initial={!connected}>
            <div className="py-4">
              <label htmlFor="trakt-id" className="font-medium">
                Client ID
              </label>
              <Help label="Client ID">填写 Trakt 公开应用（PKCE）的 Client ID。</Help>
              <div className="mt-2 flex items-center gap-3">
                <input
                  id="trakt-id"
                  className="field min-w-0 flex-1"
                  value={id}
                  disabled={locked}
                  onChange={(e) => setId(e.target.value)}
                  placeholder="Trakt Client ID"
                  spellCheck={false}
                />
                <button
                  className="btn btn-line shrink-0"
                  disabled={locked || !id.trim() || !changed}
                  onClick={save}
                >
                  保存
                </button>
              </div>
            </div>
            {status.redirect && (
              <Row
                title="回调地址"
                hint="将此地址填入 Trakt 应用的 Redirect URI。"
                status={<code className="select-all break-all">{status.redirect}</code>}
              >
                <button
                  className="btn btn-line"
                  onClick={async () => {
                    try {
                      await copyText(status.redirect);
                      toast.success("已复制回调地址");
                    } catch {
                      toast.info("请选中地址手动复制");
                    }
                  }}
                >
                  <CopyIcon size={16} />
                  复制
                </button>
              </Row>
            )}
          </Panel>
          <Panel title="观看记录同步" icon={ArrowsClockwiseIcon}>
            <Row
              title="自动双向同步"
              hint="每 10 分钟推送本库已看记录并从 Trakt 同步最新进度。"
              status={connected && status.last_sync_at ? "上次同步 " + dateTime(status.last_sync_at) : undefined}
            >
              <button
                type="button"
                role="switch"
                aria-checked={status.auto_sync ?? true}
                aria-label="自动双向同步 Trakt 观看记录"
                className="switch"
                disabled={locked}
                onClick={() => void toggleAutoSync()}
              />
            </Row>
            <Row title="手动同步" hint="立即双向对齐，或单独推送/拉取观看记录和播放进度。">
              <div className="flex flex-wrap gap-2">
                <button className="btn btn-primary" disabled={!connected || locked} onClick={() => sync("both")}>
                  <ArrowsClockwiseIcon size={16} />
                  {syncing === "both" ? "同步中…" : "双向同步"}
                </button>
                <button className="btn btn-line" disabled={!connected || locked} onClick={() => sync("push")}>
                  <ArrowUpIcon size={16} />
                  {syncing === "push" ? "推送中…" : "推送已看"}
                </button>
                <button className="btn btn-line" disabled={!connected || locked} onClick={() => sync("pull")}>
                  <ArrowDownIcon size={16} />
                  {syncing === "pull" ? "拉取中…" : "拉取进度"}
                </button>
              </div>
            </Row>
            {connected && !syncing && (syncResult || status.last_sync_detail) && (
              <p role="status" className="pb-4 text-sm text-muted">
                {syncResult || "上次同步 · " + status.last_sync_detail}
              </p>
            )}
          </Panel>
        </div>
      )}
      {confirm && (
        <ConfirmAction
          title="断开 Trakt 连接？"
          action="确认断开"
          onClose={() => setConfirm(false)}
          onConfirm={disconnect}
        >
          断开后将停止同步观看记录。
        </ConfirmAction>
      )}
    </div>
  );
}
