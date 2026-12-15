import { StarIcon } from "@phosphor-icons/react";

export function Rating({ value, className = "" }: { value?: number; className?: string }) {
  if (!value || value <= 0) return null;
  return (
    <span className={`inline-flex items-center gap-1 tabular text-sm font-medium ${className}`}>
      <StarIcon size={13} weight="fill" className="text-accent" />
      <span>{value.toFixed(1)}</span>
    </span>
  );
}
