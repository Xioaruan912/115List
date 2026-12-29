import { FolderPlusIcon, PlusIcon, ShieldCheckIcon, UserIcon } from "@phosphor-icons/react";
import { FolderPicker } from "../../components/Dialogs";
import { DeviceList } from "../../components/Devices";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence } from "motion/react";
import { useState } from "react";
import { tgvio, users } from "../../api/admin";
import { Sheet } from "../../components/Sheet";
import { EditActions, RecordRow, Records, ConfirmAction } from "./Records";
import { Help, Panel } from "./Sections";
import { hasBit, PERM_LABELS } from "../../lib/perm";
import { Role, type User } from "../../lib/types";
import { toast } from "../../stores/toast";
import { useSession } from "../../stores/session";
import { useProfiles } from "../../stores/profiles";
import { PageHeader } from "./Form";
import { ErrorState } from "../../components/ErrorState";

const ROLE_LABEL: Record<number, string> = {
  [Role.General]: "普通用户",
  [Role.Guest]: "访客",
  [Role.Admin]: "管理员",
};

function Editor({ user, onClose }: { user: User | null; onClose: () => void }) {
  const client = useQueryClient();
  const [form, setForm] = useState<Partial<User>>(
    user ?? {
      username: "",
      password: "",
      base_path: "/",
      role: Role.General,
      permission: 0,
      disabled: false,
      allow_ldap: true,
    },
  );
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [target, setTarget] = useState("/");
  const special = user?.role === Role.Admin || user?.role === Role.Guest;
  const set = (patch: Partial<User>): void => setForm((state) => ({ ...state, ...patch }));
  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      if (user) await users.update({ ...user, ...form });
      else await users.create(form);
      toast.success(user ? "已保存用户" : "已创建用户", form.username);
      await client.invalidateQueries({ queryKey: ["users"] });
      if (user) {
        void client.invalidateQueries({ queryKey: ["devices", user.id] });
        if (user.id === useSession.getState().me?.id) {
          await useSession.getState().boot();
          void client.invalidateQueries({ queryKey: ["list"] });
          void client.invalidateQueries({ queryKey: ["library"] });
        }
      }
      onClose();
    } catch (error) {
      toast.error("保存失败", error);
    }
    setBusy(false);
  };
  return (
    <Sheet
      open
      onClose={onClose}
      width={640}
      title={user ? `编辑 ${user.username}` : "新建用户"}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button
            className="btn btn-primary"
            disabled={busy || !form.username?.trim() || (!user && !form.password)}
            onClick={() => void save()}
          >
            保存
          </button>
        </>
      }
    >
      <div className="records-editor">
        <div className="grid gap-4 sm:grid-cols-2">
          <label>
            <span className="label">用户名</span>
            <input
              className="field"
              value={form.username ?? ""}
              disabled={user?.role === Role.Guest}
              onChange={(event) => set({ username: event.target.value })}
            />
          </label>
          <label>
            <span className="label">{user ? "新密码" : "密码"}</span>
            <input
              className="field"
              type="password"
              placeholder={user ? "留空保留原密码" : undefined}
              autoComplete="new-password"
              value={form.password ?? ""}
              onChange={(event) => set({ password: event.target.value })}
            />
          </label>
          <div className="sm:col-span-2">
            <div className="flex items-end justify-between gap-3">
              <label className="label mb-1.5" htmlFor="u-roots">
                根目录（一行一个）
              </label>
              <button
                type="button"
                className="btn btn-ghost mb-1 h-7 px-2 text-sm"
                onClick={() => setPicking(true)}
              >
                <FolderPlusIcon size={14} />
                添加目录
              </button>
            </div>
            <textarea
              id="u-roots"
              className="field font-mono text-sm"
              rows={Math.min(6, Math.max(2, (form.base_path ?? "/").split("\n").length))}
              value={form.base_path ?? "/"}
              spellCheck={false}
              onChange={(event) => set({ base_path: event.target.value })}
            />
          </div>
        </div>
        {form.role !== Role.Admin && (
          <Panel
            fold
            initial={!user}
            title="账户权限"
            icon={ShieldCheckIcon}
            summary={PERM_LABELS.filter(([bit]) => hasBit(form.permission ?? 0, bit)).length + " 项已开启"}
          >
            <div className="grid gap-1 sm:grid-cols-2">
              {PERM_LABELS.map(([bit, label]) => {
                const on = hasBit(form.permission ?? 0, bit);
                return (
                  <button
                    key={bit}
                    role="switch"
                    aria-checked={on}
                    type="button"
                    className="flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left text-[15px] hover:bg-[var(--hover)]"
                    onClick={() => set({ permission: (form.permission ?? 0) ^ (1 << bit) })}
                  >
                    {label}
                    <span aria-hidden="true" aria-checked={on} className="switch" />
                  </button>
                );
              })}
            </div>
          </Panel>
        )}
        {!special && (
          <div className="flex items-center justify-between rounded-xl px-3 py-2.5 hairline">
            <span className="text-[15px]">停用这个账户</span>
            <button
              type="button"
              role="switch"
              aria-label="停用这个账户"
              aria-checked={!!form.disabled}
              className="switch"
              onClick={() => set({ disabled: !form.disabled })}
            />
          </div>
        )}
        {user?.role === Role.Guest && (
          <div className="flex items-start justify-between gap-4 rounded-xl px-3 py-3 hairline">
            <div>
              <p className="text-[15px] font-medium">允许访客访问</p>
              <p className="mt-0.5 text-sm leading-relaxed text-muted">
                开启后，未登录用户可按上述权限访问根目录。
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={!form.disabled}
              aria-label="允许访客访问"
              className="switch mt-0.5 shrink-0"
              onClick={() => set({ disabled: !form.disabled })}
            />
          </div>
        )}
        {user?.role === Role.Admin && <FolderLock />}
        {user && user.role !== Role.Guest && (
          <div className="border-t border-line pt-4">
            <DeviceList userId={user.id} />
          </div>
        )}
      </div>
      <Sheet
        open={picking}
        onClose={() => setPicking(false)}
        width={520}
        title="加一个根目录"
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setPicking(false)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              onClick={() => {
                const lines = (form.base_path ?? "")
                  .split("\n")
                  .map((line) => line.trim())
                  .filter((line) => line && line !== "/");
                if (!lines.includes(target)) lines.push(target);
                set({ base_path: target === "/" ? "/" : lines.join("\n") });
                setPicking(false);
              }}
            >
              加入
            </button>
          </>
        }
      >
        <FolderPicker start="/" value={target} onChange={setTarget} />
        <p className="mt-3 truncate font-mono text-sm text-muted">{target}</p>
      </Sheet>
    </Sheet>
  );
}

/** Folder passwords for the admin, in the web UI only: WebDAV (the Player, the workers) keeps its bypass. */
export function FolderLock() {
  const query = useQuery({ queryKey: ["folder-lock"], queryFn: () => tgvio.folderLock() });
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const on = !!query.data?.enabled;
  if (query.isError) return <ErrorState compact error={query.error} onRetry={() => query.refetch()} />;
  const toggle = async (): Promise<void> => {
    try {
      setBusy(true);
      const next = await tgvio.folderLock(!on);
      client.setQueryData(["folder-lock"], next);
      void client.invalidateQueries({ queryKey: ["list"] });
      toast.success(next.enabled ? "网页里打开带密码的文件夹会先问密码" : "管理员不再被问文件夹密码");
    } catch (error) {
      toast.error("没有改成", error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-2 flex items-start justify-between gap-4 rounded-xl px-3 py-3 hairline">
      <div>
        <p className="text-[15px] font-medium">
          管理员访问加密目录<Help label="管理员访问加密目录">仅对网页生效，WebDAV 保持免密。</Help>
        </p>
        <p className="mt-0.5 text-sm leading-relaxed text-muted">网页访问需验证密码，改动即时生效。</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label="在网页里也输入文件夹密码"
        className="switch mt-0.5 shrink-0"
        disabled={query.isPending || busy}
        onClick={() => void toggle()}
      />
    </div>
  );
}

export default function Users() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["users"], queryFn: users.list });
  const [editing, setEditing] = useState<User | null | "new">(null);
  const [confirm, setConfirm] = useState<User | null>(null);
  const list = query.data?.content ?? [];
  return (
    <div className="records-page">
      <PageHeader title="用户">
        <button type="button" className="btn btn-line" onClick={() => useProfiles.getState().openManager()}>
          观影档案
        </button>
        <button className="btn btn-primary" onClick={() => setEditing("new")}>
          <PlusIcon size={16} weight="bold" />
          新建用户
        </button>
      </PageHeader>
      <Records
        items={list}
        query={query}
        placeholder="搜索用户名或根目录"
        search={(u) => [u.username, u.base_path, ROLE_LABEL[u.role]].join(" ")}
        filters={[
          ["启用", (u) => !u.disabled],
          ["停用", (u) => u.disabled],
        ]}
        empty="暂无用户"
      >
        {(rows) => (
          <ul className="records-list">
            {rows.map((user) => (
              <RecordRow
                key={user.id}
                name={user.username}
                detail={user.base_path === "/" ? "根目录" : user.base_path.split("\n").join("、")}
                icon={user.role === Role.Admin ? ShieldCheckIcon : UserIcon}
                highlight={user.role === Role.Admin}
                actions={
                  <EditActions
                    name={user.username}
                    onEdit={() => setEditing(user)}
                    onDelete={user.role === Role.General ? () => setConfirm(user) : undefined}
                  />
                }
              >
                <span>{ROLE_LABEL[user.role] ?? user.role}</span>
                <span className={user.disabled ? "" : "records-good"}>{user.disabled ? "已停用" : "已启用"}</span>
              </RecordRow>
            ))}
          </ul>
        )}
      </Records>
      <AnimatePresence>
        {editing && (
          <Editor key="editor" user={editing === "new" ? null : editing} onClose={() => setEditing(null)} />
        )}
        {confirm && (
          <ConfirmAction
            key="confirm"
            title="删除用户？"
            action="确认删除"
            onClose={() => setConfirm(null)}
            onConfirm={async () => {
              try {
                await users.remove(confirm.id);
                toast.success("已删除", confirm.username);
                setConfirm(null);
                await client.invalidateQueries({ queryKey: ["users"] });
              } catch (error) {
                toast.error("删除失败", error);
              }
            }}
          >
            将移除账户 <strong>{confirm.username}</strong>，保留已上传的文件。
          </ConfirmAction>
        )}
      </AnimatePresence>
    </div>
  );
}
