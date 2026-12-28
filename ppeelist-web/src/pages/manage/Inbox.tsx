import { ArrowClockwiseIcon, ArrowRightIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { get } from "../../lib/api";
import { formatDate } from "../../lib/format";
import { useSession } from "../../stores/session";
import { useUi } from "../../stores/ui";
import { Help } from "./Sections";
import "./records.css";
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
  {
    key: "organizer",
    title: "片库整理",
    scope: "近期自动整理记录，不扫描网盘",
    href: "/@manage/tasks?tab=review",
    link: "查看整理",
    empty: "近期未记录整理异常",
  },
  {
    key: "subscriptions",
    title: "追番订阅",
    scope: "现有订阅最后一次检查的结果",
    href: "/@manage/follow?filter=异常",
    link: "查看追番",
    empty: "未记录订阅检查失败",
  },
  {
    key: "offline",
    title: "离线下载",
    scope: "本账号保留在服务端的离线下载任务",
    href: "/@manage/tasks?filter=失败",
    link: "查看任务",
    empty: "未记录离线下载失败",
  },
  {
    key: "uploads",
    title: "续传上传",
    scope: "超过 15 分钟未更新的上传才显示待继续",
    href: "/",
    link: "查看续传",
    empty: "未记录失败或待继续的上传",
  },
];

const COUNTS: [CountKind, string][] = [
  ["review", "待确认"],
  ["failed", "失败"],
  ["stalled", "未入库"],
  ["resumable", "可继续上传"],
  ["unclaimed", "等待接手"],
];

function needsAttention(source?: Source) {
  return source?.status !== "ok" || Object.values(source.counts ?? {}).some((count) => count > 0);
}
export default function Inbox() {
  const userId = useSession((state) => state.me?.id);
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
    <div className="records-page">
      <PageHeader title="入库收件箱" detail={checkedAt ? "记录更新于 " + checkedAt : undefined}>
        <button
          type="button"
          className="btn btn-line"
          disabled={snapshot.isFetching}
          onClick={() => void snapshot.refetch()}
        >
          <ArrowClockwiseIcon size={16} className={snapshot.isFetching ? "spin" : ""} aria-hidden />
          {snapshot.isFetching ? "读取中…" : "刷新记录"}
        </button>
      </PageHeader>

      {snapshot.isError && (
        <p role="alert" className="mb-3 rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger">
          {observed ? "刷新失败，下方是上次读取的记录，不代表当前状态。" : "收件箱暂时无法读取，任务状态未知。"}
        </p>
      )}
      {!snapshot.isError && !observed && (
        <p role="status" className="text-sm text-muted">
          正在读取本地记录…
        </p>
      )}
      {observed && (
        <>
          <div className="records-list">
            {SOURCES.map((spec) => ({ spec, source: observed.sources.find((item) => item.kind === spec.key) }))
              .sort((a, b) => Number(needsAttention(b.source)) - Number(needsAttention(a.source)))
              .map(({ spec, source }) => {
                const status = source?.status ?? "unavailable";
                const counts = COUNTS.flatMap(([key, label]) => {
                  const count = source?.counts?.[key];
                  return count && count > 0 ? [{ key, label, count }] : [];
                });
                return (
                  <section key={spec.key} aria-label={spec.title} className="records-inbox">
                    <h3 className="font-semibold">
                      {spec.title}
                      <Help label={spec.title}>{spec.scope}</Help>
                    </h3>
                    <div className="space-y-1">
                      {status !== "ok" && (
                        <p className="text-danger">
                          {status === "error" ? "部分记录无法读取，状态不完整" : "暂无可验证的记录"}
                        </p>
                      )}
                      {!!counts.length && (
                        <ul className="flex flex-wrap gap-3">
                          {counts.map(({ key, label, count }) => (
                            <li key={key} className={key === "failed" ? "text-danger" : "font-medium"}>
                              {label} {count} 项
                            </li>
                          ))}
                        </ul>
                      )}
                      {!counts.length && status === "ok" && <p className="text-muted">{spec.empty}</p>}
                    </div>
                    <Link
                      href={spec.href}
                      className="btn btn-ghost"
                      onClick={spec.key === "uploads" ? () => useUi.getState().setUploads(true) : undefined}
                    >
                      {spec.link}
                      <ArrowRightIcon size={16} aria-hidden />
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
