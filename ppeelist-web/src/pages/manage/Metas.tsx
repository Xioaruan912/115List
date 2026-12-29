import { EyeIcon, EyeSlashIcon, FolderSimpleIcon, PlusIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";

import { useState } from "react";
import { metas } from "../../api/admin";
import { FolderLock } from "./Users";
import { hasBit, Perm } from "../../lib/perm";
import { useSession } from "../../stores/session";
import { Sheet } from "../../components/Sheet";
import { spring } from "../../lib/motion";
import type { Meta } from "../../lib/types";
import { toast } from "../../stores/toast";
import { Records, RecordRow, EditActions, ConfirmAction } from "./Records";
import { PageHeader } from "./Form";

function useRefreshRules() {
  const client = useQueryClient();
  return (...paths: (string | undefined)[]) => {
    const roots = paths.filter((p): p is string => !!p).map(p => p.toLowerCase().replace(/\/+$/, ""));
    void client.invalidateQueries({ queryKey: ["list"], predicate: ({ queryKey }) => {
      const path = typeof queryKey[1] === "string" ? queryKey[1].toLowerCase() : null;
      return typeof path === "string" && roots.some(root => path === root || path.startsWith(root + "/") ||
        path === (root.slice(0, root.lastIndexOf("/")) || "/"));
    } });
  };
}

const EMPTY: Partial<Meta> = {
  path: "/",
  password: "",
  p_sub: true,
  write: false,
  w_sub: false,
  hide: "",
  h_sub: false,
  readme: "",
  r_sub: false,
  header: "",
  header_sub: false,
};

function Sub({ on, onChange, label }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label + "应用到子文件夹"}
      aria-checked={on}
      className="flex min-h-10 items-center gap-3 text-sm text-muted"
      onClick={() => onChange(!on)}
    >
      <span aria-hidden="true" aria-checked={on} className="switch" />
      应用到子文件夹
    </button>
  );
}

function Editor({ meta, onClose }: { meta: Meta | null; onClose: () => void }) {
  const client = useQueryClient();
  const refreshRules = useRefreshRules();
  const [form, setForm] = useState<Partial<Meta>>(meta ?? EMPTY);
  const set = (patch: Partial<Meta>): void => setForm((state) => ({ ...state, ...patch }));
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const save = async (): Promise<void> => {
    try {
      setBusy(true);
      if (meta) await metas.update(form);
      else await metas.create(form);
      refreshRules(meta?.path, form.path);
      toast.success("已保存元信息", form.path);
      await client.invalidateQueries({ queryKey: ["metas"] });
      onClose();
    } catch (error) {
      toast.error("保存失败", error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      onClose={onClose}
      width={640}
      title={meta ? `编辑 ${meta.path}` : "新建元信息"}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button
            className="btn btn-primary"
            disabled={busy || !form.path?.startsWith("/")}
            onClick={() => void save()}
          >
            保存
          </button>
        </>
      }
    >
      <div className="records-editor">
        <label>
          <span className="label">路径</span>
          <input
            className="field"
            value={form.path ?? ""}
            onChange={(event) => set({ path: event.target.value })}
          />
        </label>
        <div>
          <label className="label" htmlFor="m-pass">
            访问密码
          </label>
          <div className="flex items-center gap-2">
            <input
              type={visible ? "text" : "password"}
              autoComplete="new-password"
              id="m-pass"
              className="field"
              value={form.password ?? ""}
              onChange={(event) => set({ password: event.target.value })}
            />
            <button
              className="icon-btn size-11 shrink-0"
              type="button"
              aria-label={visible ? "隐藏访问密码" : "显示访问密码"}
              onClick={() => setVisible(!visible)}
            >
              {visible ? <EyeSlashIcon size={20} /> : <EyeIcon size={20} />}
            </button>
          </div>
          <div className="mt-2">
            <Sub label="密码" on={!!form.p_sub} onChange={(p_sub) => set({ p_sub })} />
          </div>
          <AnimatePresence initial={false}>
            {!!form.password && !form.p_sub && (
              <motion.p
                key="sub"
                className="mt-2 text-sm text-muted"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
              >
                密码仅保护当前目录，子文件夹仍可直接访问。
              </motion.p>
            )}
          </AnimatePresence>
          {!!form.password && <AdminBypass />}
        </div>
        <div className="rounded-xl px-3 py-3 hairline">
          <div className="flex items-center justify-between gap-2">
            <span>允许所有人上传和新建</span>
            <button
              type="button"
              role="switch"
              aria-label="允许所有人上传和新建"
              aria-checked={!!form.write}
              className="switch"
              onClick={() => set({ write: !form.write })}
            />
          </div>
          <Sub label="上传和新建" on={!!form.w_sub} onChange={(w_sub) => set({ w_sub })} />
        </div>
        <div>
          <label className="label" htmlFor="m-hide">
            隐藏（每行一个正则）
          </label>
          <textarea
            id="m-hide"
            className="field font-mono text-sm"
            rows={3}
            value={form.hide ?? ""}
            onChange={(event) => set({ hide: event.target.value })}
          />
          <div className="mt-2">
            <Sub label="隐藏规则" on={!!form.h_sub} onChange={(h_sub) => set({ h_sub })} />
          </div>
        </div>
        <div>
          <label className="label" htmlFor="m-readme">
            说明（Markdown，显示在列表下方）
          </label>
          <textarea
            id="m-readme"
            className="field font-mono text-sm"
            rows={4}
            value={form.readme ?? ""}
            onChange={(event) => set({ readme: event.target.value })}
          />
          <div className="mt-2">
            <Sub label="说明" on={!!form.r_sub} onChange={(r_sub) => set({ r_sub })} />
          </div>
        </div>
      </div>
    </Sheet>
  );
}

/** Admins skip folder passwords (免密访问, which WebDAV clients rely on); offer the web-only lock. */
function AdminBypass() {
  const me = useSession((state) => state.me);
  if (!me || !hasBit(me.permission, Perm.NoPassword)) return null;
  return (
    <motion.div
      className="mt-2"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={spring.soft}
    >
      <FolderLock />
    </motion.div>
  );
}

export default function Metas() {
  const client = useQueryClient();
  const refreshRules = useRefreshRules();
  const query = useQuery({ queryKey: ["metas"], queryFn: metas.list });
  const [editing, setEditing] = useState<Meta | null | "new">(null);
  const list = query.data?.content ?? [];
  const [target, setTarget] = useState<Meta | null>(null);
  return (
    <div className="records-page">
      <PageHeader title="元信息">
        <button className="btn btn-primary" onClick={() => setEditing("new")}>
          <PlusIcon size={16} weight="bold" />
          新建规则
        </button>
      </PageHeader>
      <Records
        items={list}
        query={query}
        search={(item) => item.path}
        placeholder="搜索目录路径"
        filters={[
          ["有密码", (m) => !!m.password],
          ["可写", (m) => m.write],
          ["隐藏", (m) => !!m.hide],
        ]}
        empty="暂无目录规则"
      >
        {(rows) => (
          <ul className="records-list">
            {rows.map((m) => (
              <RecordRow
                key={m.id}
                icon={FolderSimpleIcon}
                name={m.path}
                detail={m.password ? (m.p_sub ? "密码保护含子目录" : "仅本层有密码") : "本层未设密码"}
                actions={<EditActions name={m.path} onEdit={() => setEditing(m)} onDelete={() => setTarget(m)} />}
              >
                {m.write && <span className="records-good">允许上传和新建</span>}
                {m.hide && <span>隐藏规则</span>}
                {m.readme && <span>目录说明</span>}
              </RecordRow>
            ))}
          </ul>
        )}
      </Records>
      <AnimatePresence>
        {editing && (
          <Editor key="editor" meta={editing === "new" ? null : editing} onClose={() => setEditing(null)} />
        )}
        {target && (
          <ConfirmAction
            key="delete"
            title="删除目录规则？"
            action="删除规则"
            onClose={() => setTarget(null)}
            onConfirm={async () => {
              try {
                await metas.remove(target.id);
                refreshRules(target.path);
                toast.success("已删除规则", target.path);
                setTarget(null);
                await client.invalidateQueries({ queryKey: ["metas"] });
              } catch (error) {
                toast.error("删除失败", error);
              }
            }}
          >
            将移除 <strong>{target.path}</strong> 的访问和显示规则，保留目录及文件。
          </ConfirmAction>
        )}
      </AnimatePresence>
    </div>
  );
}
