import { ArrowClockwiseIcon, ArrowRightIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { get } from "../../lib/api";
import { formatDate } from "../../lib/format";
import { useSession } from "../../stores/session";
import { PageHeader } from "./Form";

type SourceKind = "organizer" | "subscriptions" | "offline" | "uploads";
type CountKind = "review" | "failed" | "stalled" | "resumable" | "unclaimed";

interface Source {
  kind: SourceKind;
  status: "ok" | "unavailable" | "error";
  counts?: Partial<Record<CountKind, number>>;
}

interface Snapshot {
  checked_at: string;
  sources: Source[];
}

const SOURCES: { key: SourceKind; title: string; scope: string; href: string; link: string; empty: string }[] = [
  { key: "organizer", title: "片库整理", scope: "近期自动整理记录，不扫描网盘", href: "/@library", link: "前往片库", empty: "近期未记录整理异常" },
  { key: "subscriptions", title: "追番订阅", scope: "现有订阅最后一次检查的结果", href: "/@manage/follow", link: "查看追番", empty: "未记录订阅检查失败" },
  { key: "offline", title: "离线下载", scope: "本账号保留在服务端的离线下载任务", href: "/@manage/tasks", link: "查看任务", empty: "未记录离线下载失败" },
  { key: "uploads", title: "续传上传", scope: "本账号的续传记录；停更 15 分钟才显示待继续", href: "/", link: "返回文件", empty: "未记录失败或待继续的上传" },
];

const COUNTS: [CountKind, string][] = [
  ["review", "待确认"], ["failed", "失败"], ["stalled", "未入库"],
  ["resumable", "可继续上传"], ["unclaimed", "等待接手"],
];

export default function Inbox() {
  const userId = useSession(state => state.me?.id);
  const snapshot = useQuery({
    queryKey: ["tgvio-inbox", userId],
    queryFn: ({ signal }) => get<Snapshot>("/admin/ppeelist/inbox", undefined, signal),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const observed = snapshot.data;
  const checkedAt = observed ? formatDate(observed.checked_at) : "";

  return (
    <div className="space-y-6">
      <PageHeader title="入库收件箱" detail="只汇总服务器已有的异常记录，不会重跑任务或修改网盘。">
        <button type="button" className="btn btn-line" disabled={snapshot.isFetching} onClick={() => void snapshot.refetch()}>
          <ArrowClockwiseIcon size={16} className={snapshot.isFetching ? "spin" : ""} aria-hidden />
          {snapshot.isFetching ? "读取中…" : "刷新记录"}
        </button>
      </PageHeader>

      {snapshot.isError && <p role="alert" className="rounded-xl bg-danger/10 px-4 py-3 text-[13px] text-danger">
        {observed ? "刷新失败，下方是上次读取的记录，不代表当前状态。" : "收件箱暂时无法读取，任务状态未知。"}
      </p>}
      {!snapshot.isError && !observed && <p role="status" className="text-[13px] text-muted">正在读取本地记录…</p>}
      {observed && (
        <>
          {checkedAt && <p className="text-[12px] text-muted">服务器快照读取于 {checkedAt}，不是网盘实测时间。</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            {SOURCES.map(spec => {
              const source = observed.sources.find(item => item.kind === spec.key);
              const status = source?.status ?? "unavailable";
              const counts = COUNTS.flatMap(([key, label]) => {
                const count = source?.counts?.[key];
                return count && count > 0 ? [{ key, label, count }] : [];
              });
              return (
                <section key={spec.key} aria-label={spec.title} className="min-w-0 rounded-[var(--radius-tile)] bg-surface px-4 py-4 hairline">
                  <h2 className="text-[16px] font-semibold text-ink">{spec.title}</h2>
                  <p className="mt-1 text-[12px] text-muted">{spec.scope}</p>
                  {status !== "ok" && <p className="mt-3 text-[13px] text-danger">{status === "error" ? "部分记录无法读取，状态不完整" : "暂无可验证的记录"}</p>}
                  {counts.length > 0 && (
                    <ul className="mt-3 flex flex-wrap gap-2 text-[13px]">
                      {counts.map(({ key, label, count }) => (
                        <li key={key} className="rounded-lg bg-[var(--hover)] px-2 py-1 tabular">{label} {count} 项</li>
                      ))}
                    </ul>
                  )}
                  {counts.length === 0 && status === "ok" && <p className="mt-3 text-[13px] text-muted">{spec.empty}</p>}
                  <Link href={spec.href} className="btn btn-ghost -ml-2 mt-3 px-2 text-[13px]">
                    {spec.link}<ArrowRightIcon size={14} aria-hidden />
                  </Link>
                </section>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
