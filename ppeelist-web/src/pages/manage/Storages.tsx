import {
  ArrowClockwiseIcon,
  CursorClickIcon,
  FolderSimplePlusIcon,
  HardDrivesIcon,
  MagnifyingGlassIcon,
  PlusIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";
import { drivers, storages } from "../../api/admin";
import { Sheet } from "../../components/Sheet";
import { formatDate } from "../../lib/format";
import { spring } from "../../lib/motion";
import type { DriverInfo, Storage } from "../../lib/types";
import { toast } from "../../stores/toast";
import { coerce, Field, PageHeader, type FieldSpec } from "./Form";
import { ErrorState } from "../../components/ErrorState";
import { RecordRow, Records, EditActions, ConfirmAction } from "./Records";
import { reason } from "../../lib/errors";
import { Mount115Sheet, PickRoot115 } from "./Mount115";

type Values = Record<string, unknown>;

function savedAddition(storage: Storage | null): Values {
  if (!storage) return {};
  let value: unknown;
  try { value = JSON.parse(storage.addition); }
  catch { throw new Error("存储配置格式错误，已阻止覆盖"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("存储配置格式错误，已阻止覆盖");
  return value as Values;
}

function storageValue(type: string, value: unknown): unknown {
  if ((type === "number" || type === "float") && value != null && String(value).trim()) {
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(String(value).trim())) throw new Error("请检查数字格式");
    const n = Number(value);
    if (!Number.isFinite(n) || (type === "number" && !Number.isSafeInteger(n))) throw new Error("请检查数字格式");
    return n;
  }
  return coerce(type, value);
}

function initialValues(info: DriverInfo, storage: Storage | null): { common: Values; addition: Values } {
  const common: Values = {};
  const addition: Values = {};
  let saved: Values = {};
  try {
    saved = savedAddition(storage);
  } catch {
    saved = {};
  }
  for (const item of info.common) common[item.name] = storage ? (storage[item.name] ?? item.default) : item.default;
  for (const item of info.additional) addition[item.name] = item.name in saved ? saved[item.name] : item.default;
  if (!storage && info.config.default_root && "root_folder_path" in addition && !addition.root_folder_path)
    addition.root_folder_path = info.config.default_root;
  return { common, addition };
}

function Editor({ storage, onClose }: { storage: Storage | null; onClose: () => void }) {
  const client = useQueryClient();
  const list = useQuery({ queryKey: ["drivers"], queryFn: drivers.list, staleTime: Infinity });
  const [driver, setDriver] = useState(storage?.driver ?? "");
  const [filter, setFilter] = useState("");
  const info = driver ? list.data?.[driver] : undefined;
  const [values, setValues] = useState<{ common: Values; addition: Values } | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const current = values ?? (info ? initialValues(info, storage) : null);

  const pick = (name: string): void => {
    setDriver(name);
    const next = list.data?.[name];
    setValues(next ? initialValues(next, null) : null);
  };

  const missing =
    info && current
      ? [...info.common, ...info.additional].filter(
          (item) =>
            item.required &&
            item.type !== "bool" &&
            String((item.name in current.common ? current.common : current.addition)[item.name] ?? "").trim() ===
              "",
        )
      : [];

  const save = async (): Promise<void> => {
    if (!info || !current) return;
    setBusy(true);
    try {
      const body: Partial<Storage> = { ...(storage ?? {}), driver };
      for (const item of info.common) (body as Values)[item.name] = storageValue(item.type, current.common[item.name]);
      const addition = savedAddition(storage);
      for (const item of info.additional) addition[item.name] = storageValue(item.type, current.addition[item.name]);
      body.addition = JSON.stringify(addition);
      if (storage) await storages.update(body);
      else await storages.create(body);
      toast.success(storage ? "已保存存储" : "已添加存储", String(body.mount_path));
      await client.invalidateQueries({ queryKey: ["storages"] });
      void client.invalidateQueries({ queryKey: ["list"] });
      onClose();
    } catch (error) {
      toast.error("保存失败", error);
      await client.invalidateQueries({ queryKey: ["storages"] });
      void client.invalidateQueries({ queryKey: ["list"] });
    } finally {
      setBusy(false);
    }
  };

  const names = useMemo(
    () =>
      Object.keys(list.data ?? {})
        .sort((a, b) => a.localeCompare(b))
        .filter((name) => name.toLowerCase().includes(filter.toLowerCase())),
    [list.data, filter],
  );

  return (
    <Sheet
      open
      onClose={onClose}
      width={720}
      title={storage ? `编辑 ${storage.mount_path}` : driver ? `添加 ${driver}` : "选择存储驱动"}
      footer={
        driver ? (
          <>
            {!storage && (
              <button
                className="btn btn-ghost mr-auto"
                onClick={() => {
                  setDriver("");
                  setValues(null);
                }}
              >
                换驱动
              </button>
            )}
            <button className="btn btn-ghost" onClick={onClose}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy || !info || !!missing?.length}
              onClick={() => void save()}
            >
              {busy ? "保存中…" : "保存"}
            </button>
          </>
        ) : undefined
      }
    >
      <AnimatePresence mode="wait" initial={false}>
        {list.isError ? (
          <ErrorState key="error" compact error={list.error} onRetry={() => list.refetch()} />
        ) : !driver ? (
          <motion.div
            key="pick"
            initial={{ opacity: 0, x: -20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
            transition={spring.snappy}
          >
            <div className="relative mb-3">
              <MagnifyingGlassIcon size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
              <input
                className="field pl-9"
                aria-label="搜索驱动"
                placeholder="搜索驱动"
                autoFocus
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
            </div>
            {!names.length && !list.isPending && (
              <p role="status" className="py-5 text-center text-muted">
                没有匹配的驱动
              </p>
            )}
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {list.isPending &&
                Array.from({ length: 12 }, (_, i) => <div key={i} className="skeleton h-11 rounded-xl" />)}
              {names.map((name, index) => (
                <button
                  key={name}
                  className="enter flex h-11 items-center gap-2 rounded-xl px-3 text-left text-[13.5px] hairline hover:bg-[var(--hover)]"
                  style={{ "--i": Math.min(index, 24) } as React.CSSProperties}
                  onClick={() => pick(name)}
                >
                  <HardDrivesIcon size={16} className="shrink-0 text-muted" />
                  <span className="truncate">{name}</span>
                </button>
              ))}
            </div>
          </motion.div>
        ) : !info || !current ? (
          list.data ? (
            <p key="missing" role="alert">
              当前驱动不可用
            </p>
          ) : (
            <div key="loading" className="space-y-3">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="skeleton h-16 rounded-xl" />
              ))}
            </div>
          )
        ) : (
          <motion.div
            key="form"
            className="records-editor"
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            transition={spring.snappy}
          >
            {typeof info.config.alert === "string" && info.config.alert && (
              <p className="rounded-xl bg-surface px-4 py-3 text-[13px] text-muted hairline">
                {String(info.config.alert).replace(/^\w+\|/, "")}
              </p>
            )}
            <section className="grid gap-4">
              <h3 className="text-base font-semibold">通用</h3>
              {info.common.map((item) => (
                <Field
                  compact
                  key={item.name}
                  spec={item as FieldSpec}
                  value={current.common[item.name]}
                  onChange={(value) => setValues({ ...current, common: { ...current.common, [item.name]: value } })}
                />
              ))}
            </section>
            {info.additional.length > 0 && (
              <section className="grid gap-4 border-t border-line pt-5">
                <h3 className="text-base font-semibold">{driver} 选项</h3>
                {info.additional.map((item) => (
                  <Field
                    compact
                    key={item.name}
                    spec={item as FieldSpec}
                    value={current.addition[item.name]}
                    onChange={(value) =>
                      setValues({ ...current, addition: { ...current.addition, [item.name]: value } })
                    }
                    adornment={
                      driver === "115 Cloud" && item.name === "root_folder_id" ? (
                        <button type="button" className="btn btn-line shrink-0" onClick={() => setPicking(true)}>
                          <CursorClickIcon size={15} />
                          在网盘里选
                        </button>
                      ) : undefined
                    }
                  />
                ))}
              </section>
            )}
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {picking && current && (
          <PickRoot115
            key="pick-root"
            prefer={storage?.id}
            onClose={() => setPicking(false)}
            onPick={(id) => setValues({ ...current, addition: { ...current.addition, root_folder_id: id } })}
          />
        )}
      </AnimatePresence>
    </Sheet>
  );
}

export default function Storages() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["storages"], queryFn: storages.list });
  const [editing, setEditing] = useState<Storage | null | "new">(null);
  const [confirm, setConfirm] = useState<Storage | null>(null);
  const [reloading, setReloading] = useState(false);
  const [mounting, setMounting] = useState(false);
  const list = useMemo(
    () =>
      [...(query.data?.content ?? [])].sort(
        (a, b) => a.order - b.order || a.mount_path.localeCompare(b.mount_path),
      ),
    [query.data],
  );

  const [pending, setPending] = useState<number | null>(null);
  const toggle = async (storage: Storage) => {
    if (pending !== null) return;
    setPending(storage.id);
    try {
      await (storage.disabled ? storages.enable(storage.id) : storages.disable(storage.id));
      toast.success(storage.disabled ? "已启用" : "已停用", storage.mount_path);
    } catch (error) {
      toast.error("操作失败", error);
    } finally {
      await client.invalidateQueries({ queryKey: ["storages"] });
      void client.invalidateQueries({ queryKey: ["list"] });
      setPending(null);
    }
  };
  return (
    <div className="records-page">
      <PageHeader title="存储">
        <button
          className="btn btn-line"
          aria-label="重新加载"
          title="重新加载"
          disabled={reloading || pending !== null}
          onClick={async () => {
            setReloading(true);
            try {
              await storages.reloadAll();
              toast.success("已重新加载全部存储");
            } catch (error) {
              toast.error("重新加载失败", error);
            }
            setReloading(false);
            void client.invalidateQueries({ queryKey: ["storages"] });
          }}
        >
          <ArrowClockwiseIcon size={16} className={reloading ? "spin" : ""} />
          <span className="max-[480px]:hidden">重新加载</span>
        </button>
        {list.some((item) => item.driver === "115 Cloud") && (
          <button className="btn btn-line" onClick={() => setMounting(true)}>
            <FolderSimplePlusIcon size={16} />
            挂载 115
          </button>
        )}
        <button className="btn btn-primary" onClick={() => setEditing("new")}>
          <PlusIcon size={16} weight="bold" />
          添加存储
        </button>
      </PageHeader>

      <Records
        query={query}
        items={list}
        placeholder="搜索路径、驱动或备注"
        search={(m) => [m.mount_path, m.driver, m.remark].join(" ")}
        filters={[
          ["异常", (m) => !m.disabled && m.status !== "work"],
          ["停用", (m) => m.disabled],
        ]}
        empty="暂无存储，添加后即可管理挂载。"
      >
        {(rows) => (
          <ul className="records-list">
            {rows.map((m) => {
              const ok = !m.disabled && m.status === "work";
              return (
                <RecordRow
                  key={m.id}
                  name={m.mount_path}
                  icon={HardDrivesIcon}
                  highlight={ok}
                  detail={[m.driver, m.remark].filter(Boolean).join(" · ")}
                  actions={
                    <>
                      <button
                        type="button"
                        className="switch"
                        role="switch"
                        aria-checked={!m.disabled}
                        disabled={pending !== null || reloading}
                        aria-label={"启用 " + m.mount_path}
                        onClick={() => void toggle(m)}
                      />
                      <EditActions
                        name={m.mount_path}
                        disabled={pending === m.id}
                        onEdit={() => setEditing(m)}
                        onDelete={() => setConfirm(m)}
                      />
                    </>
                  }
                >
                  {pending === m.id ? (
                    <span role="status">更新中…</span>
                  ) : m.disabled ? (
                    "已停用"
                  ) : ok ? (
                    <>
                      <span className="records-good">正常</span>
                      {m.modified && <span>{formatDate(m.modified)} 更新</span>}
                    </>
                  ) : (
                    <span className="text-danger" title={m.status}>
                      {reason(m.status)}
                    </span>
                  )}
                </RecordRow>
              );
            })}
          </ul>
        )}
      </Records>
      <AnimatePresence>
        {editing && (
          <Editor key="editor" storage={editing === "new" ? null : editing} onClose={() => setEditing(null)} />
        )}
        {mounting && <Mount115Sheet key="mount115" onClose={() => setMounting(false)} />}
        {confirm && (
          <ConfirmAction
            key="confirm"
            title="删除存储？"
            action="确认删除"
            onClose={() => setConfirm(null)}
            onConfirm={async () => {
              try {
                await storages.remove(confirm.id);
                toast.success("已删除", confirm.mount_path);
                setConfirm(null);
                await client.invalidateQueries({ queryKey: ["storages"] });
                void client.invalidateQueries({ queryKey: ["list"] });
              } catch (error) {
                toast.error("删除失败", error);
              }
            }}
          >
            将移除挂载 <strong>{confirm.mount_path}</strong>，保留存储里的文件。
          </ConfirmAction>
        )}
      </AnimatePresence>
    </div>
  );
}
