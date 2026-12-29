import { CaretDownIcon, QuestionIcon, type Icon } from "@phosphor-icons/react";
import { useId, useState, type ReactNode } from "react";

export function Help({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!children) return null;
  return (
    <>
      <button
        type="button"
        className="manage-help"
        aria-label={label + "说明"}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <QuestionIcon size={17} />
      </button>
      <span id={id} className="manage-note" hidden={!open}>
        {children}
      </span>
    </>
  );
}

export function Row({
  title,
  hint,
  status,
  children,
}: {
  title: string;
  hint?: ReactNode;
  status?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="manage-row">
      <div className="min-w-0">
        <span className="font-medium">{title}</span>
        {hint && <Help label={title}>{hint}</Help>}
        {status && <div className="mt-1 text-sm text-muted">{status}</div>}
      </div>
      <div className="manage-actions">{children}</div>
    </div>
  );
}

export function Panel({
  title,
  icon: Glyph,
  summary,
  children,
  fold = false,
  initial = false,
  onOpenChange,
}: {
  title: string;
  icon: Icon;
  summary?: ReactNode;
  children: ReactNode;
  fold?: boolean;
  initial?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(initial);
  const id = useId();
  const header = (
    <>
      <Glyph size={20} className="shrink-0 text-accent-text" weight="duotone" />
      <span>{title}</span>
      {summary && <span className="ml-auto truncate text-sm font-normal text-muted">{summary}</span>}
      {fold && (
        <CaretDownIcon
          size={17}
          className={`shrink-0 text-muted motion-safe:transition-transform ${summary ? "" : "ml-auto"} ${open ? "rotate-180" : ""}`}
        />
      )}
    </>
  );
  return (
    <section className="manage-panel">
      {fold ? (
        <h3>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            className="manage-panel-title"
            onClick={() => { setOpen(!open); onOpenChange?.(!open); }}
          >
            {header}
          </button>
        </h3>
      ) : (
        <h3 className="manage-panel-title">{header}</h3>
      )}
      <div id={id} className="manage-panel-body" hidden={fold && !open}>
        {children}
      </div>
    </section>
  );
}

export function LibraryHeading({
  label,
  enabled,
  toggle,
  children,
  help,
}: {
  label: string;
  enabled: boolean;
  toggle: () => void;
  children: ReactNode;
  help: string;
}) {
  return (
    <section className="manage-library">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <span className="font-medium">{label}</span>
          <Help label={label}>{help}</Help>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={label}
          className="switch shrink-0"
          onClick={toggle}
        />
      </div>
      <dl>{children}</dl>
    </section>
  );
}
export function Metric({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
