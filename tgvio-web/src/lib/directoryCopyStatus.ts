export function directoryCopyStatus(type: string, status: string | undefined, state: number) {
  if (type !== "copy" || !status) return null;

  // Exact server status phrases, not a guess from task names, paths, or byte counts.
  if (status === "src object is dir, added all copy tasks of objs" || status === "src object is dir, added all merge tasks of objs") {
    return { kind: "dispatched", text: "已派发子任务，尚未确认整个目录复制完成。" } as const;
  }
  if (status === "directory copy stopped; the destination may be partial") {
    return { kind: "stopped", text: "目录复制未完成，目标目录可能已有部分内容。请先核对目标。" } as const;
  }
  if (status === "directory copy completed") {
    return state === 2
      ? { kind: "complete", text: "目录复制任务已完成，目标内容未另行核对。" } as const
      : { kind: "processing", text: "正在等待目录复制任务的最终结果。" } as const;
  }
  const copying = /^copying directory \((\d+) files completed\)$/.exec(status);
  if (copying) return { kind: "processing", text: `正在复制目录，已写入 ${copying[1]} 个文件。` } as const;
  return null;
}
