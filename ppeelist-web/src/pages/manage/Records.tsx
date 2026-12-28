import { PencilSimpleIcon, TrashIcon, type Icon } from "@phosphor-icons/react";
import { useState, type ReactNode } from "react";
import { Sheet } from "../../components/Sheet";
import { ErrorState } from "../../components/ErrorState";
import { SettingSearch } from "./Directory";
import "./records.css";

export function Records<T>({
  items,
  filters,
  search,
  placeholder,
  empty,
  children,
  query,
}: {
  items: readonly T[];
  filters: readonly [string, (item: T) => boolean][];
  search?: (item: T) => string;
  placeholder?: string;
  empty: ReactNode;
  children: (items: T[]) => ReactNode;
  query?: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown };
}) {
  const [filter, setFilter] = useState(() => {
    if (typeof window === "undefined") return "";
    const param = new URLSearchParams(window.location.search).get("filter") ?? "";
    return filters.some(([name]) => name === param) ? param : "";
  });
  const [text, setText] = useState("");
  const term = text.trim().toLowerCase();
  const match = filters.find(([name]) => name === filter)?.[1];
  const searched = term && search ? items.filter((item) => search(item).toLowerCase().includes(term)) : items;
  const visible = match ? searched.filter(match) : [...searched];
  if (query?.isPending) return <div role="status" aria-label="正在加载" className="skeleton h-40 rounded-2xl" />;
  if (query?.isError && !items.length)
    return (
      <ErrorState
        className="overflow-x-clip"
        error={query.error}
        onRetry={async () => {
          await query.refetch();
        }}
      />
    );
  return (
    <>
      {query?.isError && (
        <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 text-danger">
          刷新失败，显示上次记录
          <button className="btn btn-line" onClick={() => void query.refetch()}>
            重试
          </button>
        </div>
      )}
      {(items.length > 0 || filter || text) && (
        <div className="records-tools">
          <div role="group" aria-label="筛选" className="records-tabs">
            <button type="button" aria-pressed={!filter} onClick={() => setFilter("")}>
              全部 <span>{searched.length}</span>
            </button>
            {filters.map(([name, test]) => (
              <button key={name} type="button" aria-pressed={filter === name} onClick={() => setFilter(name)}>
                {name} <span>{searched.filter(test).length}</span>
              </button>
            ))}
          </div>
          {search && placeholder && (
            <SettingSearch label={placeholder} placeholder={placeholder} query={text} setQuery={setText} />
          )}
        </div>
      )}
      {!visible.length ? (
        <div role="status" className="records-empty">
          {filter || term ? (
            <>
              没有匹配的记录
              <button
                type="button"
                className="btn btn-line"
                onClick={() => {
                  setFilter("");
                  setText("");
                }}
              >
                清除筛选
              </button>
            </>
          ) : (
            empty
          )}
        </div>
      ) : (
        children(visible)
      )}
    </>
  );
}

export function RecordRow({
  icon: Glyph,
  name,
  detail,
  actions,
  children,
  highlight = false,
}: {
  icon: Icon;
  name: string;
  detail?: ReactNode;
  actions: ReactNode;
  children?: ReactNode;
  highlight?: boolean;
}) {
  return (
    <li className="records-row">
      <span aria-hidden className={"records-icon" + (highlight ? " highlighted" : "")}>
        <Glyph size={21} weight="duotone" />
      </span>
      <div className="records-identity">
        <strong>{name}</strong>
        {detail && <div>{detail}</div>}
      </div>
      <div className="records-info">{children}</div>
      <div className="records-actions">{actions}</div>
    </li>
  );
}

export function EditActions({
  name,
  onEdit,
  onDelete,
  disabled,
}: {
  name: string;
  onEdit: () => void;
  onDelete?: () => void;
  disabled?: boolean;
}) {
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        className="icon-btn"
        title="编辑"
        aria-label={"编辑 " + name}
        onClick={onEdit}
      >
        <PencilSimpleIcon size={19} />
      </button>
      {onDelete && (
        <button
          type="button"
          disabled={disabled}
          className="icon-btn hover:text-danger"
          title="删除"
          aria-label={"删除 " + name}
          onClick={onDelete}
        >
          <TrashIcon size={19} />
        </button>
      )}
    </>
  );
}

export function ConfirmAction({
  open = true,
  title,
  children,
  action,
  onClose,
  onConfirm,
}: {
  open?: boolean;
  title: string;
  children: ReactNode;
  action: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Sheet
      open={open}
      title={title}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <button className="btn btn-ghost" disabled={busy} onClick={onClose}>
            返回
          </button>
          <button
            className="btn btn-danger"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "处理中…" : action}
          </button>
        </>
      }
    >
      <div className="records-confirm">{children}</div>
    </Sheet>
  );
}
