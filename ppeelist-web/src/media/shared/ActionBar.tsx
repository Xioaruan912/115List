import type { ReactNode } from "react";

export function ActionBar({ primary, secondary }: { primary?: ReactNode; secondary?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2.5">
      {primary}
      {secondary}
    </div>
  );
}
