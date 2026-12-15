import {
  CheckIcon,
  FilmSlateIcon,
  FolderPlusIcon,
  GearIcon,
  HeartIcon,
  LockSimpleIcon,
  PencilSimpleIcon,
  PlusIcon,
  ShieldCheckIcon,
  SmileyIcon,
  SparkleIcon,
  StarFourIcon,
  TrashIcon,
  UserIcon,
  XIcon,
} from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "wouter";
import {
  profilesApi,
  type FamilyProfile,
  type ProfileColor,
  type ProfileIcon,
} from "../api/profiles";
import { reason } from "../lib/errors";
import { spring } from "../lib/motion";
import { isGuest } from "../lib/perm";
import { activeProfileOf, useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { toast } from "../stores/toast";
import { FolderPicker } from "./Dialogs";
import { Sheet } from "./Sheet";

const COLOR_STYLES: Record<ProfileColor, { label: string; bg: string; fg: string; ring: string }> = {
  lime: { label: "青柠", bg: "rgba(196, 236, 92, 0.16)", fg: "var(--accent-text)", ring: "rgba(196, 236, 92, 0.45)" },
  sky: { label: "晴蓝", bg: "rgba(56, 189, 248, 0.16)", fg: "#38bdf8", ring: "rgba(56, 189, 248, 0.45)" },
  amber: { label: "暖琥珀", bg: "rgba(251, 191, 36, 0.16)", fg: "#f59e0b", ring: "rgba(251, 191, 36, 0.45)" },
  rose: { label: "珊瑚红", bg: "rgba(251, 113, 133, 0.16)", fg: "#fb7185", ring: "rgba(251, 113, 133, 0.45)" },
  teal: { label: "松石绿", bg: "rgba(45, 212, 191, 0.16)", fg: "#2dd4bf", ring: "rgba(45, 212, 191, 0.45)" },
  slate: { label: "冷灰", bg: "rgba(148, 163, 184, 0.18)", fg: "var(--ink)", ring: "rgba(148, 163, 184, 0.42)" },
};

const COLORS: ProfileColor[] = ["lime", "sky", "amber", "rose", "teal", "slate"];
const ICONS: { key: ProfileIcon; label: string }[] = [
  { key: "user", label: "经典" },
  { key: "smile", label: "笑脸" },
  { key: "star", label: "星芒" },
  { key: "heart", label: "心形" },
  { key: "film", label: "胶片" },
  { key: "sparkle", label: "闪耀" },
];

function renderIcon(icon: ProfileIcon, size: number) {
  switch (icon) {
    case "smile": return <SmileyIcon size={size} weight="duotone" />;
    case "star": return <StarFourIcon size={size} weight="duotone" />;
    case "heart": return <HeartIcon size={size} weight="duotone" />;
    case "film": return <FilmSlateIcon size={size} weight="duotone" />;
    case "sparkle": return <SparkleIcon size={size} weight="duotone" />;
    default: return <UserIcon size={size} weight="duotone" />;
  }
}

export function ProfileAvatar({
  color = "lime",
  icon = "user",
  size = "md",
  selected = false,
}: {
  color?: ProfileColor;
  icon?: ProfileIcon;
  size?: "sm" | "md" | "lg";
  selected?: boolean;
}) {
  const tone = COLOR_STYLES[color] ?? COLOR_STYLES.lime;
  const dim = size === "sm" ? "size-7 rounded-[8px]" : size === "lg" ? "size-16 rounded-[18px]" : "size-10 rounded-[12px]";
  const iconSize = size === "sm" ? 15 : size === "lg" ? 30 : 19;
  return (
    <span
      className={`grid shrink-0 place-items-center transition-transform ${dim}`}
      style={{
        background: tone.bg,
        color: tone.fg,
        boxShadow: selected ? `inset 0 0 0 2px ${tone.ring}` : `inset 0 0 0 1px ${tone.ring}`,
      }}
      aria-hidden="true"
    >
      {renderIcon(icon, iconSize)}
    </span>
  );
}

/** Compact header button showing the active family profile and opening the switcher. */
export function ProfileChip() {
  const me = useSession(s => s.me);
  const ownerName = useProfiles(s => s.ownerName);
  const ownerColor = useProfiles(s => s.ownerColor);
  const activeId = useProfiles(s => s.activeId);
  const items = useProfiles(s => s.items);
  const openSwitcher = useProfiles(s => s.openSwitcher);

  if (!me || isGuest(me)) return null;
  const active = activeProfileOf({ activeId, items });
  const name = active ? active.name : (ownerName || me.username);
  const color: ProfileColor = active ? active.color : ownerColor;
  const icon: ProfileIcon = active ? active.icon : "user";

  return (
    <button
      type="button"
      onClick={openSwitcher}
      aria-label={`切换观影档案（当前：${name}）`}
      title={`当前档案：${name}`}
      className="flex h-9 max-w-[148px] shrink-0 items-center gap-2 rounded-[11px] bg-surface px-1.5 pr-2.5 text-[13px] text-ink hairline transition-colors hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent touch:h-11 max-sm:pr-1.5"
    >
      <ProfileAvatar color={color} icon={icon} size="sm" />
      <span className="truncate font-medium max-sm:hidden">{name}</span>
      {active?.kids && (
        <span className="rounded-full bg-accent-soft px-1.5 py-0.5 text-[12px] font-medium text-accent-text max-sm:hidden">
          儿童
        </span>
      )}
    </button>
  );
}

function PinChallenge({
  targetName,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  targetName: string;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onSubmit: (pin: string) => void;
}) {
  const [pin, setPin] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (error) {
      setPin("");
      inputRef.current?.focus();
    }
  }, [error]);

  const handleChange = (raw: string): void => {
    const clean = raw.replace(/\D/g, "").slice(0, 4);
    setPin(clean);
    if (clean.length === 4 && !busy) {
      onSubmit(clean);
    }
  };

  const handleForm = (e: FormEvent): void => {
    e.preventDefault();
    if (pin.length === 4 && !busy) onSubmit(pin);
  };

  return (
    <form onSubmit={handleForm} className="mx-auto mt-2 max-w-[340px] space-y-4 text-center">
      <div className="mx-auto grid size-12 place-items-center rounded-[14px] bg-surface text-accent-text hairline">
        <LockSimpleIcon size={22} weight="duotone" />
      </div>
      <div>
        <h3 className="text-[17px] font-semibold tracking-[-0.02em]">进入「{targetName}」</h3>
        <p className="mt-1 text-[13.5px] text-muted">请输入 4 位数字口令</p>
      </div>
      <div className="flex justify-center">
        <input
          ref={inputRef}
          type="password"
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={4}
          autoComplete="one-time-code"
          aria-label="4 位档案口令"
          value={pin}
          onChange={e => handleChange(e.target.value)}
          disabled={busy}
          placeholder="••••"
          className="h-12 w-44 rounded-[12px] bg-surface text-center font-mono text-[22px] tracking-[0.45em] text-ink hairline outline-none focus-visible:ring-2 focus-visible:ring-accent"
        />
      </div>
      {error && <p className="text-[13px] text-danger" role="alert">{error}</p>}
      <div className="flex items-center justify-center gap-2.5 pt-1">
        <button type="button" className="btn btn-ghost h-11 px-4 text-[14px]" onClick={onCancel} disabled={busy}>
          返回
        </button>
        <button type="submit" className="btn btn-primary h-11 px-5 text-[14px]" disabled={pin.length !== 4 || busy}>
          {busy ? "验证中…" : "确认解锁"}
        </button>
      </div>
    </form>
  );
}

/** Centered Apple TV style "Who's watching" profile switcher modal. */
export function ProfilePickerModal() {
  const [, navigate] = useLocation();
  const me = useSession(s => s.me);
  const open = useProfiles(s => s.switcherOpen);
  const closeSwitcher = useProfiles(s => s.closeSwitcher);
  const openManager = useProfiles(s => s.openManager);
  const ownerName = useProfiles(s => s.ownerName);
  const ownerColor = useProfiles(s => s.ownerColor);
  const ownerHasPin = useProfiles(s => s.ownerHasPin);
  const ownerUnlocked = useProfiles(s => s.ownerUnlocked);
  const items = useProfiles(s => s.items);
  const activeId = useProfiles(s => s.activeId);
  const switchProfile = useProfiles(s => s.switchProfile);
  const activeLocked = useProfiles(s => s.activeLocked);
  const canDismiss = !activeLocked && (activeId !== "" || ownerUnlocked);

  const [pinTarget, setPinTarget] = useState<{ id: string; name: string } | null>(null);
  const [pinError, setPinError] = useState("");
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      setPinTarget(null);
      setPinError("");
      setBusy(false);
      return;
    }
    const prev = document.activeElement as HTMLElement | null;
    const timer = window.setTimeout(() => {
      const first = dialogRef.current?.querySelector<HTMLElement>("button:not([disabled]), input:not([disabled])");
      first?.focus();
    }, 30);
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        if (canDismiss) {
          e.preventDefault();
          closeSwitcher();
        }
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, [open, closeSwitcher, canDismiss]);

  if (!me || isGuest(me)) return null;

  const ownerDisplay = ownerName || me.username;

  const handleSelect = async (id: string, name: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setPinError("");
    try {
      const res = await switchProfile(id, undefined, navigate);
      if (res === "need_pin") {
        setPinTarget({ id, name });
      } else {
        toast.success(`已切换至「${name}」`);
      }
    } catch (err) {
      toast.error("切换失败", err);
    } finally {
      setBusy(false);
    }
  };

  const handlePinSubmit = async (pin: string): Promise<void> => {
    if (!pinTarget || busy) return;
    setBusy(true);
    setPinError("");
    try {
      await switchProfile(pinTarget.id, pin, navigate);
      toast.success(`已切换至「${pinTarget.name}」`);
      setPinTarget(null);
    } catch (err) {
      setPinError(reason(err));
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 grid place-items-center p-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
        >
          <div className="absolute inset-0 bg-black/65 backdrop-blur-md" onClick={canDismiss ? closeSwitcher : undefined} />
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="profile-picker-title"
            className="glass relative w-full max-w-[660px] overflow-hidden rounded-[22px] p-5 hairline sm:p-7"
            style={{ boxShadow: "var(--shadow-float)" }}
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={spring.sheet}
          >
            <div className="flex items-center justify-between gap-3">
              <h2 id="profile-picker-title" className="text-[20px] font-semibold tracking-[-0.03em] sm:text-[22px]">
                谁在观看
              </h2>
              {canDismiss && (
                <button
                  type="button"
                  className="icon-btn size-11"
                  aria-label="关闭"
                  onClick={closeSwitcher}
                >
                  <XIcon size={18} />
                </button>
              )}
            </div>

            {pinTarget ? (
              <div className="py-4">
                <PinChallenge
                  targetName={pinTarget.name}
                  busy={busy}
                  error={pinError}
                  onCancel={() => { setPinTarget(null); setPinError(""); }}
                  onSubmit={p => void handlePinSubmit(p)}
                />
              </div>
            ) : (
              <>
                <div className={`mt-5 grid grid-cols-2 gap-3 ${items.length === 0 ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>
                  {/* Primary owner card */}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSelect("", ownerDisplay)}
                    className={`group relative flex min-h-[126px] flex-col items-center justify-center gap-2.5 rounded-[14px] p-4 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                      activeId === "" ? "bg-raised hairline" : "bg-surface/75 hairline hover:bg-[var(--hover)]"
                    }`}
                  >
                    <ProfileAvatar color={ownerColor} icon="user" size="lg" selected={activeId === ""} />
                    <div className="min-w-0 max-w-full">
                      <p className="truncate text-[14.5px] font-medium text-ink">{ownerDisplay}</p>
                      <p className="mt-0.5 flex items-center justify-center gap-1 text-[12px] text-muted">
                        <span>主档案</span>
                        {ownerHasPin && <LockSimpleIcon size={12} aria-label="已设口令" />}
                      </p>
                    </div>
                    {activeId === "" && (
                      <span className="absolute right-2.5 top-2.5 grid size-5 place-items-center rounded-full bg-accent text-accent-ink">
                        <CheckIcon size={12} weight="bold" />
                      </span>
                    )}
                  </button>

                  {/* Family member sub-profiles */}
                  {items.map(prof => {
                    const isActive = activeId === prof.id;
                    return (
                      <button
                        key={prof.id}
                        type="button"
                        disabled={busy || prof.scope_unavailable}
                        onClick={() => void handleSelect(prof.id, prof.name)}
                        className={`group relative flex min-h-[126px] flex-col items-center justify-center gap-2.5 rounded-[14px] p-4 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                          isActive ? "bg-raised hairline" : "bg-surface/75 hairline hover:bg-[var(--hover)]"
                        }`}
                      >
                        <ProfileAvatar color={prof.color} icon={prof.icon} size="lg" selected={isActive} />
                        <div className="min-w-0 max-w-full">
                          <p className="truncate text-[14.5px] font-medium text-ink">{prof.name}</p>
                          <p className="mt-0.5 flex items-center justify-center gap-1 text-[12px] text-muted">
                            <span>{prof.scope_unavailable ? "目录范围已变更" : prof.kids ? "儿童模式" : prof.can_write ? "可整理" : "只读观看"}</span>
                            {prof.has_pin && <LockSimpleIcon size={12} aria-label="已设口令" />}
                          </p>
                        </div>
                        {isActive && (
                          <span className="absolute right-2.5 top-2.5 grid size-5 place-items-center rounded-full bg-accent text-accent-ink">
                            <CheckIcon size={12} weight="bold" />
                          </span>
                        )}
                      </button>
                    );
                  })}

                  {/* Quick add tile when under limit */}
                  {items.length < 8 && canDismiss && (!activeId || ownerHasPin) && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={openManager}
                      className="flex min-h-[126px] flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-line p-4 text-muted transition-colors hover:border-ink/30 hover:bg-[var(--hover)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <span className="grid size-12 place-items-center rounded-[14px] bg-surface hairline">
                        <PlusIcon size={22} />
                      </span>
                      <span className="text-[13.5px] font-medium">添加成员</span>
                    </button>
                  )}
                </div>

                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                  <p className="text-[13px] text-muted">
                    每位成员拥有独立的「继续观看」、想看片单与目录权限。
                  </p>
                  <button
                    type="button"
                    className="btn btn-line h-11 gap-2 px-4 text-[13.5px]"
                    onClick={openManager}
                  >
                    <GearIcon size={15} />
                    管理档案
                  </button>
                </div>
              </>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/** Manager sheet for owner settings and creating/editing/deleting family sub-profiles. */
export function ProfileManagerSheet() {
  const me = useSession(s => s.me);
  const open = useProfiles(s => s.managerOpen);
  const closeManager = useProfiles(s => s.closeManager);
  const ownerName = useProfiles(s => s.ownerName);
  const ownerColor = useProfiles(s => s.ownerColor);
  const ownerHasPin = useProfiles(s => s.ownerHasPin);
  const ownerUnlocked = useProfiles(s => s.ownerUnlocked);
  const promptOnOpen = useProfiles(s => s.promptOnOpen);
  const items = useProfiles(s => s.items);
  const unlockOwner = useProfiles(s => s.unlockOwner);
  const saveOwner = useProfiles(s => s.saveOwner);
  const saveProfile = useProfiles(s => s.saveProfile);
  const deleteProfile = useProfiles(s => s.deleteProfile);

  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockErr, setUnlockErr] = useState("");

  // Mode: "list" | "owner" | { editing profile or "new" }
  const [view, setView] = useState<"list" | "owner" | "edit">("list");

  // Owner form
  const [oName, setOName] = useState("");
  const [oColor, setOColor] = useState<ProfileColor>("lime");
  const [oPrompt, setOPrompt] = useState(false);
  const [oPin, setOPin] = useState("");
  const [oClearPin, setOClearPin] = useState(false);

  // Member form
  const [editId, setEditId] = useState("");
  const [mName, setMName] = useState("");
  const [mColor, setMColor] = useState<ProfileColor>("sky");
  const [mIcon, setMIcon] = useState<ProfileIcon>("smile");
  const [mKids, setMKids] = useState(false);
  const [mOnlyKidsCat, setMOnlyKidsCat] = useState(false);
  const [mCanWrite, setMCanWrite] = useState(false);
  const [mPaths, setMPaths] = useState<string[]>([]);
  const [mPin, setMPin] = useState("");
  const [mClearPin, setMClearPin] = useState(false);
  const [mHasPin, setMHasPin] = useState(false);
  const [pickingDir, setPickingDir] = useState(false);
  const [pickerPath, setPickerPath] = useState("/");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) {
      setView("list");
      setPickingDir(false);
      setUnlockErr("");
    }
  }, [open]);

  if (!me || isGuest(me)) return null;

  const startOwnerEdit = (): void => {
    setOName(ownerName || me.username);
    setOColor(ownerColor || "lime");
    setOPrompt(promptOnOpen);
    setOPin("");
    setOClearPin(false);
    setView("owner");
  };

  const startMemberEdit = (prof?: FamilyProfile): void => {
    if (prof) {
      setEditId(prof.id);
      setMName(prof.name);
      setMColor(prof.color);
      setMIcon(prof.icon);
      setMKids(!!prof.kids);
      setMOnlyKidsCat(!!prof.only_kids_cat);
      setMCanWrite(!!prof.can_write);
      setMPaths(prof.paths ? [...prof.paths] : []);
      setMHasPin(!!prof.has_pin);
    } else {
      setEditId("");
      setMName("");
      setMColor("amber");
      setMIcon("smile");
      setMKids(false);
      setMOnlyKidsCat(false);
      setMCanWrite(false);
      setMPaths([]);
      setMHasPin(false);
    }
    setMPin("");
    setMClearPin(false);
    setPickingDir(false);
    setPickerPath("/");
    setView("edit");
  };

  const handleSaveOwner = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (oPin && !/^\d{4}$/.test(oPin)) {
      toast.error("口令格式不对", "请输入 4 位数字，或留空不修改。");
      return;
    }
    setBusy(true);
    try {
      await saveOwner({
        owner_name: oName.trim() || me.username,
        owner_color: oColor,
        prompt_on_open: oPrompt,
        new_pin: oPin,
        clear_pin: oClearPin,
      });
      toast.success("主档案设置已保存");
      setView("list");
    } catch (err) {
      toast.error("保存失败", err);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMember = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!mName.trim()) {
      toast.error("请输入成员名称");
      return;
    }
    if (mPin && !/^\d{4}$/.test(mPin)) {
      toast.error("口令格式不对", "请输入 4 位数字，或留空不修改。");
      return;
    }
    setBusy(true);
    try {
      const originalPaths = items.find(p => p.id === editId)?.paths ?? [];
      await saveProfile({
        id: editId || undefined,
        name: mName.trim(),
        color: mColor,
        icon: mIcon,
        kids: mKids,
        only_kids_cat: mKids && mOnlyKidsCat,
        can_write: !mKids && mCanWrite,
        paths: editId && JSON.stringify(originalPaths) === JSON.stringify(mPaths) ? undefined : mPaths,
        new_pin: mPin,
        clear_pin: mClearPin,
      });
      toast.success(editId ? "成员档案已更新" : "已添加成员档案");
      setView("list");
    } catch (err) {
      toast.error("保存失败", err);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (prof: FamilyProfile): Promise<void> => {
    setBusy(true);
    try {
      await deleteProfile(prof.id);
      toast.success(`已移除「${prof.name}」`);
      if (editId === prof.id) setView("list");
    } catch (err) {
      toast.error("删除失败", err);
    } finally {
      setBusy(false);
    }
  };

  const addPickedPath = (p: string): void => {
    if (!p || mPaths.includes(p)) {
      setPickingDir(false);
      return;
    }
    setMPaths(prev => [...prev, p]);
    setPickingDir(false);
  };

  const locked = ownerHasPin && !ownerUnlocked;
  const sheetTitle = locked
    ? "验证主档案口令"
    : view === "owner"
      ? "主档案设置"
      : view === "edit"
        ? (editId ? `编辑「${mName || "成员"}」` : "新建成员档案")
        : "管理观影档案";

  return (
    <Sheet
      open={open}
      onClose={closeManager}
      width={560}
      title={sheetTitle}
      footer={
        locked ? undefined : view === "owner" ? (
          <>
            <button type="button" className="btn btn-ghost h-11" onClick={() => setView("list")}>返回</button>
            <button type="submit" form="owner-profile-form" className="btn btn-primary h-11" disabled={busy}>
              {busy ? "保存中…" : "保存"}
            </button>
          </>
        ) : view === "edit" ? (
          <>
            <button type="button" className="btn btn-ghost h-11" onClick={() => setView("list")}>返回</button>
            <button type="submit" form="member-profile-form" className="btn btn-primary h-11" disabled={busy || !mName.trim()}>
              {busy ? "保存中…" : "保存"}
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-primary h-11" onClick={closeManager}>完成</button>
        )
      }
    >
      {locked ? (
        <div className="py-4">
          <PinChallenge
            targetName={ownerName || me.username}
            busy={unlockBusy}
            error={unlockErr}
            onCancel={closeManager}
            onSubmit={async pin => {
              setUnlockBusy(true);
              setUnlockErr("");
              try {
                await unlockOwner(pin);
              } catch (err) {
                setUnlockErr(reason(err));
              } finally {
                setUnlockBusy(false);
              }
            }}
          />
        </div>
      ) : view === "list" ? (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3 rounded-[14px] bg-surface p-3.5 hairline">
            <div className="flex min-w-0 items-center gap-3">
              <ProfileAvatar color={ownerColor} icon="user" size="md" />
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className="truncate text-[15px] font-medium">{ownerName || me.username}</p>
                  <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[12px] font-medium text-accent-text">主档案</span>
                </div>
                <p className="mt-0.5 text-[13px] text-muted">
                  {ownerHasPin ? "已设 4 位口令锁" : "未设口令"} · {promptOnOpen ? "每次打开询问" : "记住上次选择"}
                </p>
              </div>
            </div>
            <button type="button" className="btn btn-line h-10 shrink-0 px-3 text-[13.5px]" onClick={startOwnerEdit}>
              <PencilSimpleIcon size={15} />设置
            </button>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-medium text-muted">家庭成员（{items.length}/8）</h3>
              {items.length < 8 && (
                <button type="button" className="btn btn-line h-10 gap-1.5 px-3 text-[13.5px]" onClick={() => startMemberEdit()}>
                  <PlusIcon size={15} />添加成员
                </button>
              )}
            </div>

            {items.length === 0 ? (
              <div className="rounded-[14px] border border-dashed border-line p-5 text-center text-[13.5px] text-muted">
                还没有成员档案。为伴侣、父母或孩子建一个档案，观影进度与片单互不干扰。
              </div>
            ) : (
              <ul className="space-y-2">
                {items.map(prof => (
                  <li key={prof.id} className="flex items-center justify-between gap-3 rounded-[14px] bg-surface p-3 hairline">
                    <div className="flex min-w-0 items-center gap-3">
                      <ProfileAvatar color={prof.color} icon={prof.icon} size="md" />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="truncate text-[14.5px] font-medium">{prof.name}</p>
                          {prof.kids && (
                            <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[12px] font-medium text-accent-text">儿童</span>
                          )}
                          {prof.has_pin && <LockSimpleIcon size={14} className="text-muted" aria-label="已设口令" />}
                        </div>
                        <p className="mt-0.5 truncate text-[12.5px] text-muted">
                          {prof.scope_unavailable ? "原目录已不可用，请重新分配" : prof.paths?.length ? `限 ${prof.paths.length} 个目录` : "继承主账号公开目录"}
                          {prof.only_kids_cat ? " · 仅动画与纪录片" : ""}
                          {prof.can_write ? " · 允许上传整理" : " · 只读"}
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button type="button" className="icon-btn size-10" aria-label={`编辑 ${prof.name}`} onClick={() => startMemberEdit(prof)}>
                        <PencilSimpleIcon size={16} />
                      </button>
                      <button type="button" className="icon-btn size-10 text-danger hover:bg-danger/10" aria-label={`删除 ${prof.name}`}
                        disabled={busy} onClick={() => void handleDelete(prof)}>
                        <TrashIcon size={16} />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : view === "owner" ? (
        <form id="owner-profile-form" onSubmit={e => void handleSaveOwner(e)} className="space-y-4">
          <label className="block">
            <span className="label">主档案名称</span>
            <input className="field h-11" value={oName} onChange={e => setOName(e.target.value)} maxLength={24} placeholder={me.username} />
          </label>
          <div>
            <span className="label">头像色调</span>
            <div className="mt-1.5 flex flex-wrap gap-2">
              {COLORS.map(c => (
                <button key={c} type="button" onClick={() => setOColor(c)}
                  className={`flex h-10 items-center gap-2 rounded-[10px] px-3 text-[13px] hairline ${oColor === c ? "bg-raised font-medium" : "bg-surface text-muted"}`}>
                  <span className="size-3.5 rounded-full" style={{ background: COLOR_STYLES[c].fg }} />
                  {COLOR_STYLES[c].label}
                </button>
              ))}
            </div>
          </div>
          <label className="flex cursor-pointer items-start justify-between gap-3 rounded-[14px] bg-surface p-3.5 hairline">
            <div>
              <p className="text-[14px] font-medium">每次打开时询问「谁在观看」</p>
              <p className="mt-0.5 text-[12.5px] text-muted">适合客厅大屏与家人共用平板，新标签页打开时弹出档案选择。</p>
            </div>
            <input type="checkbox" className="mt-1 size-4 accent-[var(--accent)]" checked={oPrompt} onChange={e => setOPrompt(e.target.checked)} />
          </label>
          <div className="rounded-[14px] bg-surface p-3.5 hairline space-y-3">
            <div className="flex items-center gap-2">
              <ShieldCheckIcon size={17} className="text-accent-text" />
              <p className="text-[14px] font-medium">主档案 4 位数字口令</p>
            </div>
            <p className="text-[12.5px] text-muted">
              设置后，从儿童或家人档案切回主档案、以及修改任何档案配置时都需要验证此口令。
            </p>
            <input
              className="field h-11 font-mono tracking-[0.3em]"
              type="password"
              inputMode="numeric"
              maxLength={4}
              value={oPin}
              onChange={e => { setOPin(e.target.value.replace(/\D/g, "").slice(0, 4)); setOClearPin(false); }}
              placeholder={ownerHasPin ? "留空保持原口令，输入 4 位数字可更换" : "输入 4 位数字启用口令锁"}
            />
            {ownerHasPin && (
              <label className="flex items-center gap-2 text-[13px] text-muted">
                <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={oClearPin} onChange={e => { setOClearPin(e.target.checked); if (e.target.checked) setOPin(""); }} />
                清除主档案口令
              </label>
            )}
          </div>
        </form>
      ) : (
        <form id="member-profile-form" onSubmit={e => void handleSaveMember(e)} className="space-y-4">
          <div className="flex items-center gap-3.5">
            <ProfileAvatar color={mColor} icon={mIcon} size="lg" selected />
            <label className="min-w-0 flex-1">
              <span className="label">成员名称</span>
              <input className="field h-11" value={mName} onChange={e => setMName(e.target.value)} maxLength={24} placeholder="例如：小朋友、伴侣、爸妈" autoFocus />
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <span className="label">色调</span>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {COLORS.map(c => (
                  <button key={c} type="button" onClick={() => setMColor(c)} aria-label={COLOR_STYLES[c].label}
                    className={`grid size-9 place-items-center rounded-[10px] hairline ${mColor === c ? "ring-2 ring-accent" : ""}`}
                    style={{ background: COLOR_STYLES[c].bg }}>
                    <span className="size-3.5 rounded-full" style={{ background: COLOR_STYLES[c].fg }} />
                  </button>
                ))}
              </div>
            </div>
            <div>
              <span className="label">图标</span>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {ICONS.map(ic => (
                  <button key={ic.key} type="button" onClick={() => setMIcon(ic.key)} aria-label={ic.label}
                    className={`grid size-9 place-items-center rounded-[10px] hairline ${mIcon === ic.key ? "bg-raised text-accent-text ring-2 ring-accent" : "bg-surface text-muted"}`}>
                    {renderIcon(ic.key, 17)}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-2 rounded-[14px] bg-surface p-3.5 hairline">
            <label className="flex cursor-pointer items-start justify-between gap-3">
              <div>
                <p className="text-[14px] font-medium">儿童模式</p>
                <p className="mt-0.5 text-[12.5px] text-muted">切入后直达片库海报墙，自动隐藏找资源、体检与管理入口并强制只读。</p>
              </div>
              <input type="checkbox" className="mt-1 size-4 accent-[var(--accent)]" checked={mKids} onChange={e => setMKids(e.target.checked)} />
            </label>
            {mKids && (
              <label className="flex cursor-pointer items-start justify-between gap-3 border-t border-line pt-2.5">
                <div>
                  <p className="text-[13.5px] font-medium">仅展示动画与纪录片</p>
                  <p className="mt-0.5 text-[12.5px] text-muted">片库中只保留动画与纪录片分类内容。</p>
                </div>
                <input type="checkbox" className="mt-1 size-4 accent-[var(--accent)]" checked={mOnlyKidsCat} onChange={e => setMOnlyKidsCat(e.target.checked)} />
              </label>
            )}
            {!mKids && (
              <label className="flex cursor-pointer items-start justify-between gap-3 border-t border-line pt-2.5">
                <div>
                  <p className="text-[13.5px] font-medium">允许上传与整理文件</p>
                  <p className="mt-0.5 text-[12.5px] text-muted">关闭时该成员仅可浏览和观看，无法删除或修改网盘内容。</p>
                </div>
                <input type="checkbox" className="mt-1 size-4 accent-[var(--accent)]" checked={mCanWrite} onChange={e => setMCanWrite(e.target.checked)} />
              </label>
            )}
          </div>

          <div className="space-y-2.5 rounded-[14px] bg-surface p-3.5 hairline">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-[14px] font-medium">可见目录范围</p>
                <p className="mt-0.5 text-[12.5px] text-muted">不添加则继承主账号公开目录；扩展空间目录始终自动屏蔽。</p>
              </div>
              <button type="button" className="btn btn-line h-9 shrink-0 gap-1.5 px-3 text-[13px]" onClick={() => setPickingDir(v => !v)}>
                <FolderPlusIcon size={15} />{pickingDir ? "收起" : "添加目录"}
              </button>
            </div>
            {mPaths.length > 0 && (
              <ul className="space-y-1.5">
                {mPaths.map(p => (
                  <li key={p} className="flex items-center justify-between gap-2 rounded-[10px] bg-bg px-3 py-2 text-[13px] hairline">
                    <span className="truncate font-mono">{p}</span>
                    <button type="button" className="text-muted hover:text-danger" aria-label={`移除 ${p}`}
                      onClick={() => setMPaths(prev => prev.filter(x => x !== p))}>
                      <XIcon size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {pickingDir && (
              <div className="space-y-2 pt-1">
                <FolderPicker
                  start="/"
                  value={pickerPath}
                  onChange={setPickerPath}
                  fetcher={profilesApi.dirs}
                  cacheKey="profile-dirs"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[12.5px] text-muted">当前：{pickerPath}</span>
                  <button type="button" className="btn btn-primary h-9 px-3.5 text-[13px]" onClick={() => addPickedPath(pickerPath)}>
                    添加当前目录
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2 rounded-[14px] bg-surface p-3.5 hairline">
            <p className="text-[14px] font-medium">成员 4 位口令（可选）</p>
            <input
              className="field h-11 font-mono tracking-[0.3em]"
              type="password"
              inputMode="numeric"
              maxLength={4}
              value={mPin}
              onChange={e => { setMPin(e.target.value.replace(/\D/g, "").slice(0, 4)); setMClearPin(false); }}
              placeholder={mHasPin ? "留空保持原口令，输入 4 位数字可更换" : "留空则无需口令直接切换"}
            />
            {mHasPin && (
              <label className="flex items-center gap-2 text-[13px] text-muted">
                <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={mClearPin} onChange={e => { setMClearPin(e.target.checked); if (e.target.checked) setMPin(""); }} />
                清除该成员口令
              </label>
            )}
          </div>
        </form>
      )}
    </Sheet>
  );
}

/** Root mount for profile switcher and manager modals. */
export function ProfileModals() {
  return (
    <>
      <ProfilePickerModal />
      <ProfileManagerSheet />
    </>
  );
}
