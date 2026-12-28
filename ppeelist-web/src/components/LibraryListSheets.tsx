import { beginListWrite, useProfileListKey } from "../media/services/profileLists";
import { CheckIcon, CopyIcon, FolderPlusIcon, PlusIcon, ShareNetworkIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { libraryExtra, type LibraryList } from "../api/libraryExtra";
import type { LibraryItem } from "../api/posters";
import { randomCode, shareUrl } from "../api/share";
import { copyText } from "../lib/links";
import { spring } from "../lib/motion";
import { toast } from "../stores/toast";
import { QrCode } from "./Share";
import { Sheet } from "./Sheet";

export function AddToListSheet({
  item,
  lists,
  onClose,
}: {
  item: LibraryItem | null;
  lists: LibraryList[];
  onClose: () => void;
}) {
  const client = useQueryClient();
  const scopedKey = useProfileListKey("library-lists");
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const lastItemRef = useRef<LibraryItem | null>(item);
  if (item) lastItemRef.current = item;
  const shown = item ?? lastItemRef.current;

  useEffect(() => {
    if (!item) setNewName("");
  }, [item]);

  if (!shown) return null;
  const itemKey = `${shown.kind}/${shown.id}`;

  const toggle = async (list: LibraryList): Promise<void> => {
    setBusy(true);
    try {
      const applyResult = beginListWrite(client, scopedKey);
      const res = await libraryExtra.mutateList({ action: "toggle_item", id: list.id, item: itemKey });
      if (!applyResult({ lists: res.lists })) return;
      toast.success(res.added ? `已加入「${list.name}」` : `已移出「${list.name}」`, shown.title);
    } catch (e) {
      toast.error("操作失败", e);
    } finally {
      setBusy(false);
    }
  };

  const createAndAdd = async (): Promise<void> => {
    const name = newName.trim();
    if (!name) return;
    setBusy(true);
    try {
      const applyResult = beginListWrite(client, scopedKey);
      const res = await libraryExtra.mutateList({ action: "create", name, item: itemKey });
      if (!applyResult({ lists: res.lists })) return;
      setNewName("");
      toast.success(`已创建片单「${name}」并加入`, shown.title);
    } catch (e) {
      toast.error("创建失败", e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={!!item} onClose={onClose} width={440} title={`加入片单 · ${shown.title}`}>
      <div className="space-y-4">
        <form
          className="flex gap-2"
          onSubmit={e => {
            e.preventDefault();
            void createAndAdd();
          }}
        >
          <input
            type="text"
            className="field flex-1 text-[13.5px]"
            placeholder="新建片单名称，如「周末恐怖夜」"
            value={newName}
            onChange={e => setNewName(e.target.value)}
            maxLength={40}
          />
          <button type="submit" disabled={busy || !newName.trim()} className="btn btn-primary h-10 shrink-0 px-3.5 text-[13.5px]">
            <PlusIcon size={15} weight="bold" />新建
          </button>
        </form>

        {lists.length > 0 ? (
          <ul className="divide-y divide-line overflow-hidden rounded-[14px] bg-surface hairline">
            {lists.map(list => {
              const has = list.items.includes(itemKey);
              return (
                <li key={list.id}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void toggle(list)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--hover)]"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[14px] font-medium text-ink">{list.name}</p>
                      <p className="text-[12px] text-muted tabular">{list.items.length} 部</p>
                    </div>
                    <span
                      className={`grid size-6 shrink-0 place-items-center rounded-full transition-colors ${
                        has ? "bg-accent text-accent-ink" : "hairline text-transparent"
                      }`}
                    >
                      <CheckIcon size={13} weight="bold" />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="py-6 text-center text-[13px] text-muted">
            <FolderPlusIcon size={28} className="mx-auto mb-2 text-faint" />
            还没有自建片单，在上方输入名称即可创建一个。
          </div>
        )}
      </div>
    </Sheet>
  );
}

const EXPIRY_DAYS: [number, string][] = [
  [1, "1 天"],
  [7, "7 天"],
  [30, "30 天"],
  [0, "永久"],
];

export function ShareListSheet({ list, onClose }: { list: LibraryList | null; onClose: () => void }) {
  const [days, setDays] = useState(7);
  const [locked, setLocked] = useState(true);
  const [pwd, setPwd] = useState(() => randomCode());
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ id: string; pwd: string; count: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const lastListRef = useRef<LibraryList | null>(list);
  if (list) lastListRef.current = list;
  const shown = list ?? lastListRef.current;

  useEffect(() => {
    if (list) {
      setMade(null);
      setCopied(false);
      setPwd(randomCode());
    }
  }, [list?.id]);

  if (!shown) return null;

  const create = async (): Promise<void> => {
    setBusy(true);
    try {
      const res = await libraryExtra.shareList({
        id: shown.id,
        days,
        pwd: locked ? pwd.trim() : "",
        max_accessed: 0,
      });
      setMade({ id: res.id, pwd: res.pwd, count: res.files.length });
    } catch (e) {
      toast.error("生成分享失败", e);
    } finally {
      setBusy(false);
    }
  };

  const url = made ? shareUrl(made.id, made.pwd) : "";
  const copy = async (): Promise<void> => {
    if (!url) return;
    await copyText(`${shown.name} ${url}`);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <Sheet open={!!list} onClose={onClose} width={460} title={made ? "片单分享已生成" : `分享片单 · ${shown.name}`}>
      {!made ? (
        <div className="space-y-4">
          <p className="text-[13px] text-muted">
            生成可公开访问的片单海报墙链接（包含当前片单中 {shown.items.length} 部可分享影视，访客可在线播放）。
          </p>
          <div>
            <span className="label">有效期</span>
            <div className="grid grid-cols-4 rounded-[12px] bg-surface p-1 hairline" role="radiogroup" aria-label="有效期">
              {EXPIRY_DAYS.map(([d, label]) => {
                const active = days === d;
                return (
                  <button
                    key={d}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setDays(d)}
                    className={`relative h-9 rounded-[9px] text-[13px] font-medium transition-colors ${active ? "text-ink" : "text-muted hover:text-ink"}`}
                  >
                    {active && <motion.span layoutId="share-list-expiry" className="absolute inset-0 rounded-[9px] bg-raised shadow-xs" transition={spring.snappy} />}
                    <span className="relative">{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 rounded-[12px] bg-surface p-3.5 hairline">
            <div>
              <p className="text-[14px] font-medium text-ink">需要提取码</p>
              <p className="text-[12px] text-muted">链接已自带提取码参数，扫码直达</p>
            </div>
            <button type="button" role="switch" aria-checked={locked} aria-label="需要提取码" className="switch" onClick={() => setLocked(v => !v)} />
          </div>
          {locked && (
            <input
              type="text"
              className="field font-mono text-[14px]"
              value={pwd}
              onChange={e => setPwd(e.target.value)}
              placeholder="4 位提取码"
              aria-label="提取码"
            />
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn btn-ghost" onClick={onClose}>取消</button>
            <button type="button" disabled={busy || (locked && !pwd.trim())} className="btn btn-primary" onClick={() => void create()}>
              <ShareNetworkIcon size={15} />{busy ? "生成中…" : "生成片单链接"}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-4 text-center">
          <div className="rounded-[18px] bg-white p-4 shadow-md">
            <QrCode text={url} size={184} />
          </div>
          <div className="space-y-1">
            <p className="text-[14px] font-medium text-ink">包含 {made.count} 部影视</p>
            {made.pwd && <p className="font-mono text-[13px] text-muted">提取码：{made.pwd}</p>}
          </div>
          <p className="w-full break-all rounded-[10px] bg-surface px-3 py-2 font-mono text-[12px] text-muted hairline">{url}</p>
          <button type="button" className="btn btn-primary w-full" onClick={() => void copy()}>
            {copied ? <><CheckIcon size={16} weight="bold" />已复制片单链接</> : <><CopyIcon size={16} />复制片单与链接</>}
          </button>
        </div>
      )}
    </Sheet>
  );
}
