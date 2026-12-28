import { ArrowDownIcon, CaretRightIcon, CheckIcon, FolderSimpleIcon, LinkIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { ApiError, getProfileHeaders } from "../lib/api";
import { apiBase } from "../lib/config";
import { isGuest } from "../lib/perm";
import { encodePath } from "../lib/path";
import { newReceipt, visibleShareNames, writeReceipt, type ShareReceipt } from "../lib/shareReceipts";
import { useSession } from "../stores/session";
import { useProfiles } from "../stores/profiles";
import { ReceiptDetail, ShareHistory } from "./ShareReceipts";
import { share115, type ShareItem, type SharePeek } from "../api/share115";
import * as actions from "../lib/actions";
import { formatBytes } from "../lib/format";
import { kindOf } from "../lib/kind";
import { reason } from "../lib/errors";
import { useLibraryScope } from "../hooks/useLibraryScope";
import { FolderPicker } from "./Dialogs";
import { ErrorState } from "./ErrorState";
import { KindIcon } from "./KindIcon";
import { Sheet } from "./Sheet";

/**
 * 转存 115 分享: paste a share link (with its 提取码), see what it holds,
 * walk into its folders, tick what to keep and save it into the open folder.
 * 115 copies the files on its side; nothing passes through the server.
 */

type Crumb = { id: string; name: string };

type DialogProps = { dir: string; onClose: () => void };

function receiptOwner(me: ReturnType<typeof useSession.getState>["me"], profile: ReturnType<typeof useProfiles.getState>) {
  if (!me || isGuest(me) || profile.userId !== me.id || !profile.loaded || profile.loadFailed || profile.activeLocked || profile.switcherOpen) return null;
  const active = profile.items.find(item => item.id === profile.activeId);
  if (profile.activeId ? (!active || active.scope_unavailable || (active.has_pin && !getProfileHeaders().token)) : !profile.ownerUnlocked) return null;
  const api = new URL(apiBase || "/", location.origin);
  return JSON.stringify([api.origin, api.pathname, me.id, me.username, profile.activeId, active?.created_at]);
}

export function Share115Dialog(props: DialogProps) {
  const me = useSession(state => state.me);
  const profile = useProfiles();
  const owner = receiptOwner(me, profile);
  const actor = JSON.stringify([me?.id, me?.username, me?.base_path, profile.activeId, owner]);
  const openedBy = useRef(actor);
  const changed = actor !== openedBy.current;
  // Even the caller-supplied default folder belongs to the previous account.
  useEffect(() => { if (changed) props.onClose(); }, [changed, props.onClose]);
  return changed ? null : <ShareForm {...props} owner={owner} actor={actor}/>;
}

function ShareForm({ dir, onClose, owner, actor }: DialogProps & { owner: string | null; actor: string }) {
  const [, navigate] = useLocation();
  const [result, setResult] = useState<{ receipt: ShareReceipt; stored: boolean } | null>(null);
  const openTarget = (path: string) => { onClose(); navigate(encodePath(path)); };
  const [link, setLink] = useState("");
  const [peek, setPeek] = useState<SharePeek | null>(null);
  const [trail, setTrail] = useState<Crumb[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // 影视库 is where a share normally goes; the folder can be changed here.
  const scope = useLibraryScope();
  const [target, setTarget] = useState("");
  const [pickOpen, setPickOpen] = useState(false);
  const dirTo = target || scope.paths[0] || dir;

  const read = async (inside?: Crumb, path: Crumb[] = []): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const out = await share115.peek(link, dirTo, inside?.id ?? "");
      setPeek(out);
      setTrail(inside ? [...path, inside] : []);
      setPicked(new Set(out.items.map(item => item.id)));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const save = async (): Promise<void> => {
    if (!peek || saving || loading) return;
    setSaving(true);
    const receipt = newReceipt(dirTo, picked.size);
    const chosen = peek.items.filter(item => picked.has(item.id));
    writeReceipt(owner, receipt, true); // survive a page reload before the response
    const current = () => {
      const me = useSession.getState().me, profile = useProfiles.getState();
      return JSON.stringify([me?.id, me?.username, me?.base_path, profile.activeId, receiptOwner(me, profile)]) === actor;
    };
    const show = (next: ShareReceipt) => {
      const stored = writeReceipt(owner, next);
      if (current()) setResult({ receipt: next, stored });
    };
    try {
      const reply = await share115.save(link, dirTo, [...picked], trail.at(-1)?.id ?? "");
      const accepted: ShareReceipt = { ...receipt, state: "accepted", wrapped: !!reply?.made };
      show(accepted);
      if (current()) {
        // Use the existing destination refresh, never a second list or subfolder scan.
        void actions.reload(dirTo, true, false, { current, onRead: list => {
          if (current()) show({ ...accepted, visible: visibleShareNames(reply, chosen, list) });
        } });
        if (dirTo !== dir) void actions.reload(dir, true, false, { current });
      }
    } catch (err) {
      const rejected = err instanceof ApiError && [400, 401, 403, 423].includes(err.code);
      show({ ...receipt, state: rejected ? "rejected" : "unconfirmed" });
    } finally {
      setSaving(false);
    }
  };

  const toggle = (id: string): void => setPicked(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const items = peek?.items ?? [];

  if (result) return <Sheet open onClose={onClose} width={580} title="转存回执" footer={<>
    <button type="button" className="btn btn-ghost" onClick={onClose}>关闭</button>
    <button type="button" className="btn btn-primary" onClick={() => openTarget(result.receipt.target)}>打开目标目录</button>
  </>}>
    <div role="status"><ReceiptDetail receipt={result.receipt}/></div>
    <p className="mt-3 text-[12px] text-muted">{result.stored ? "此回执只保存在本浏览器，可在「转存 115 分享」里重新查看。" : "此回执未保存在本浏览器。"}</p>
  </Sheet>;

  return (
    <Sheet open onClose={onClose} width={580} title="转存 115 分享"
      footer={peek ? (
        <>
          {items.length > 1 && (
            <button className="btn btn-ghost mr-auto" onClick={() => setPicked(picked.size ? new Set() : new Set(items.map(item => item.id)))}>
              {picked.size ? "全不选" : "全选"}
            </button>
          )}
          <button className="btn btn-ghost" onClick={onClose}>取消</button>
          <button className="btn btn-primary" disabled={!picked.size || picked.size > 500 || saving || loading} onClick={() => void save()}>
            <ArrowDownIcon size={15} />{saving ? "转存中…" : `转存 ${picked.size} 项`}
          </button>
        </>
      ) : (
        <>
          <button className="btn btn-ghost" onClick={onClose}>取消</button>
          <button className="btn btn-primary" disabled={!link.trim() || loading} onClick={() => void read()}>{loading ? "读取中…" : "读取分享"}</button>
        </>
      )}>
      {!peek && (
        <>
          <label className="label" htmlFor="share115-link">分享链接</label>
          <textarea id="share115-link" className="field text-[13px]" rows={3} value={link} autoFocus spellCheck={false}
            onChange={event => setLink(event.target.value)}
            placeholder={"https://115.com/s/sw…?password=abcd\n也可以直接粘贴「链接 + 提取码」整段文字"} />
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[12.5px] text-muted">
            <span className="shrink-0">保存到</span>
            <code className="min-w-0 flex-1 truncate text-ink">{dirTo}</code>
            <button type="button" className="btn btn-ghost h-8 px-2 text-[12.5px]" onClick={() => setPickOpen(open => !open)}>
              {pickOpen ? "收起" : "更改"}
            </button>
          </div>
          {pickOpen && (
            <div className="mt-2">
              <FolderPicker start={dirTo} value={dirTo} onChange={path => { setTarget(path); setPickOpen(false); }} />
            </div>
          )}
          <p className="mt-2 text-[12.5px] text-muted">由 115 在网盘里直接复制，不进服务器。</p>
          {owner && <ShareHistory scope={owner} openTarget={openTarget}/>}
          {!!error && <ErrorState compact className="mt-4" error={error} onRetry={() => void read()} />}
        </>
      )}
      {peek && (
        <>
          <div className="flex items-center gap-2 text-[13px]">
            <LinkIcon size={15} className="shrink-0 text-muted" />
            <nav className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]" aria-label="分享里的位置">
              <button className={`shrink-0 rounded-[8px] px-1.5 py-1 ${trail.length ? "text-muted hover:bg-[var(--hover)] hover:text-ink" : "font-medium"}`}
                disabled={!trail.length || loading} onClick={() => void read()}>{peek.title || "分享"}</button>
              {trail.map((crumb, index) => (
                <span key={crumb.id} className="flex shrink-0 items-center">
                  <CaretRightIcon size={12} className="mx-0.5 text-faint" />
                  <button className={`rounded-[8px] px-1.5 py-1 ${index === trail.length - 1 ? "font-medium" : "text-muted hover:bg-[var(--hover)] hover:text-ink"}`}
                    disabled={index === trail.length - 1 || loading} onClick={() => void read(crumb, trail.slice(0, index))}>{crumb.name}</button>
                </span>
              ))}
            </nav>
            {loading && <span className="spin size-4 rounded-full border-2 border-line-strong border-t-accent" />}
            <button type="button" className="btn btn-ghost h-8 shrink-0 px-2 text-[12.5px]" disabled={loading || saving}
              onClick={() => { setPeek(null); setTrail([]); setError(null); setPickOpen(false); }}>
              更换链接
            </button>
          </div>
          {!!error && <p className="mt-2 text-[12.5px] text-danger">{reason(error)}</p>}
          {!items.length && <p className="py-10 text-center text-[13px] text-muted">这里是空的</p>}
          <ul className="mt-2 max-h-[min(52dvh,420px)] divide-y divide-line overflow-y-auto">
            {items.map((item: ShareItem) => {
              const on = picked.has(item.id);
              return (
                <li key={item.id} className="flex items-center gap-2 py-1.5">
                  <button type="button" aria-pressed={on} aria-label={`选择 ${item.name}`} onClick={() => toggle(item.id)}
                    className="-ml-2 grid size-10 shrink-0 place-items-center rounded-full hover:bg-[var(--hover)]">
                    <span className={`grid size-[18px] place-items-center rounded-full transition-colors ${on ? "bg-accent text-accent-ink" : "hairline"}`}>
                      {on && <CheckIcon size={11} weight="bold" />}
                    </span>
                  </button>
                  <span className="shrink-0 text-muted">
                    {item.is_dir ? <FolderSimpleIcon size={17} weight="fill" className="text-accent-text opacity-80" /> : <KindIcon kind={kindOf({ name: item.name, is_dir: false, type: 0 })} size={17} />}
                  </span>
                  {item.is_dir ? (
                    <button className="min-w-0 flex-1 truncate text-left text-[14px] hover:underline" disabled={loading} onClick={() => void read({ id: item.id, name: item.name }, trail)}>{item.name}</button>
                  ) : (
                    <span className="min-w-0 flex-1 truncate text-[14px]">{item.name}</span>
                  )}
                  <span className="shrink-0 text-[12px] text-faint tabular">{item.size ? formatBytes(item.size) : ""}</span>
                </li>
              );
            })}
          </ul>
          {peek.count > items.length && <p className="mt-2 text-[12px] text-faint">只列出了前 {items.length} 项（共 {peek.count} 项），可以进子文件夹分开转存。</p>}
          {picked.size > 500 && <p className="mt-2 text-[12px] text-danger">每次最多转存 500 项，请减少所选条目。</p>}
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-faint">
            <span className="min-w-0 flex-1 truncate">将保存到 {dirTo}</span>
            <button type="button" className="btn btn-ghost h-8 shrink-0 px-2 text-[12.5px]" disabled={saving}
              onClick={() => setPickOpen(open => !open)}>
              {pickOpen ? "收起" : "更改"}
            </button>
          </div>
          {pickOpen && (
            <div className="mt-2">
              <FolderPicker start={dirTo} value={dirTo} onChange={path => { setTarget(path); setPickOpen(false); }} />
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}
