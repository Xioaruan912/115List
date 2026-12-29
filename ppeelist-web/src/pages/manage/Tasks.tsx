import { useQueryClient } from "@tanstack/react-query";
import { ArrowClockwiseIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { AutoOrganized, TaskRow, taskStatus, useServerTasks } from "../../components/Transfers";
import { taskName } from "../../lib/taskName";
import { PageHeader } from "./Form";
import { Records } from "./Records";

export default function Tasks() {
  const { groups, refreshType, refresh, anyPending, problems, recovering, verified } = useServerTasks();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const rows = groups.flatMap((group) =>
    group.rows.map(({ task, fresh }) => ({
      task,
      fresh,
      type: group.type,
      label: group.label,
      ...taskStatus(group.type, task),
    })),
  );
  return (
    <div className="records-page">
      <PageHeader title="任务">
        <button
          type="button"
          className="btn btn-line"
          disabled={busy || recovering}
          onClick={async () => {
            setBusy(true);
            try {
              await Promise.all([refresh(), client.invalidateQueries({ queryKey: ["organize-recent"] })]);
            } finally {
              setBusy(false);
            }
          }}
        >
          <ArrowClockwiseIcon size={16} className={busy || recovering ? "spin" : ""} />
          刷新
        </button>
      </PageHeader>
      {problems.length > 0 && (
        <p role="alert" className="mb-3 text-danger">
          {problems.join("、")} 读取失败，
          {recovering ? "正在重试…" : rows.some((r) => !r.fresh) ? "保留上次记录" : "请刷新重试"}
        </p>
      )}
      {anyPending && !rows.length && !problems.length && (
        <div role="status" aria-label="读取中" className="skeleton h-36 rounded-2xl" />
      )}
      {(verified || rows.length > 0) && (
        <Records
          items={rows}
          placeholder="搜索任务名称或类型"
          search={(row) => row.label + " " + taskName(row.task.name)}
          filters={[
            ["进行中", (r) => r.live],
            ["失败", (r) => r.failed],
            ["完成", (r) => r.done],
          ]}
          empty="暂无服务器任务"
        >
          {(visible) => (
            <div className="records-tasks manage-stack">
              {groups.map(({ type, label }) => {
                const entries = visible
                  .filter((row) => row.type === type)
                  .sort((a, b) => Number(b.live) - Number(a.live) || Number(b.failed) - Number(a.failed));
                if (!entries.length) return null;
                return (
                  <section key={type}>
                    <h3>
                      {label} <span className="ml-1 text-sm font-normal text-muted">{entries.length}</span>
                    </h3>
                    <ul>
                      {entries.map(({ task, fresh }) => (
                        <TaskRow key={task.id} task={task} fresh={fresh} type={type} onChange={() => refreshType(type)} />
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
          )}
        </Records>
      )}
      <div id="auto-organize-section" className="mt-6">
        <AutoOrganized center />
      </div>
    </div>
  );
}
