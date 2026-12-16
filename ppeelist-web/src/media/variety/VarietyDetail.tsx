import { join } from "../../lib/path";
import { useState } from "react";
import type { DetailProps } from "../core/detail";
import { Episodes } from "../shared/PlaybackOptions";
import { DateSelector } from "./DateSelector";

export function VarietyDetail(data: DetailProps) {
  const [selected, select] = useState("全部");
  const months = Array.from(new Set(data.episodes.flatMap(ep => ep.air ? [ep.air.slice(0, 7)] : []))).sort();
  const active = months.length > 1 && months.includes(selected) ? selected : "全部";
  const episodes = active === "全部" ? data.episodes : data.episodes.filter(ep => ep.air?.startsWith(active));
  const changeMonth = (month: string) => {
    select(month);
    if (month === "全部") return;
    const available = data.episodes.filter(ep => ep.air?.startsWith(month) && ep.file);
    const first = available[0]?.file;
    if (first && !available.some(ep => ep.file === data.current)) data.onSelect(join(data.dir, first));
  };
  return (
    <div className="space-y-3">
      {months.length > 1 && <DateSelector dates={["全部", ...months]} activeDate={active} onSelect={changeMonth} />}
      <Episodes key={active} data={{ ...data, episodes }} kind="variety" unit="期" role="issue" />
    </div>
  );
}
