import {
  ArrowSquareOutIcon, ArrowsLeftRightIcon, CheckSquareIcon, CopyIcon, DownloadSimpleIcon, FolderPlusIcon, InfoIcon,
  FilmSlateIcon, LinkIcon, TextAaIcon, PencilSimpleIcon, ShareNetworkIcon, SubtitlesIcon, TrashIcon, UploadSimpleIcon, ArrowClockwiseIcon,
} from "@phosphor-icons/react";
import { useLocation } from "wouter";
import { useLibraryScope } from "../hooks/useLibraryScope";
import { useDir } from "../hooks/useDir";
import * as actions from "../lib/actions";
import { basename, encodePath, join } from "../lib/path";
import { isFilm, kindOf } from "../lib/kind";
import { can, isGuest, Perm } from "../lib/perm";
import { useSession } from "../stores/session";
import { readDirectorySelection, useUi } from "../stores/ui";
import { useUploads } from "../stores/uploads";
import { pickFiles } from "./DirectoryView";
import { Menu, type MenuEntry } from "./Menu";

export function ContextMenu() {
  const menu = useUi(state => state.menu);
  const closeMenu = useUi(state => state.closeMenu);
  // Re-render the menu when the selection or its committed view changes.
  useUi(state => state.selected);
  useUi(state => state.directorySelection);
  const me = useSession(state => state.me);
  const list = useDir(menu?.dir ?? "/");
  const [, navigate] = useLocation();
  const ui = useUi.getState;
  const library = useLibraryScope();

  let entries: MenuEntry[] = [];
  if (menu) {
    const dir = menu.dir;
    const obj = menu.obj;
    const active = readDirectorySelection(dir);
    const batch = obj && active && active.names.has(obj.name) && active.names.size > 1;
    if (!obj) {
      const writable = can(me, Perm.Write, list.data?.write);
      entries = [
        ...(writable ? [
          { label: "新建文件夹", icon: <FolderPlusIcon size={15} />, run: () => ui().openDialog({ kind: "mkdir", dir }) },
          { label: "上传文件", icon: <UploadSimpleIcon size={15} />, run: () => pickFiles(files => useUploads.getState().add(dir, files)) },
          "divider" as const,
        ] : []),
        { label: "刷新", icon: <ArrowClockwiseIcon size={15} />, run: () => void actions.reload(dir, true, true) },
        ...(dir !== "/" && !isGuest(me) && library.has(dir) ? [{ label: "找字幕…", icon: <SubtitlesIcon size={15} />, run: () => ui().openDialog({ kind: "subtitle-search", path: dir, isDir: true, title: basename(dir) }) }] : []),
        ...(dir !== "/" && can(me, Perm.Rename) && !isGuest(me) && library.has(dir) ? [{ label: "整理这个文件夹…", icon: <TextAaIcon size={15} />, run: () => ui().openDialog({ kind: "tmdb-rename", targets: [{ path: dir }] }) }] : []),
        { label: "全选", icon: <CheckSquareIcon size={15} />, hint: "Ctrl A", disabled: !active?.scope.items.length, run: () => {
          if (active && readDirectorySelection(dir, active.scope)) ui().select(dir, active.scope.byName.keys());
        } },
      ];
    } else if (batch && active) {
      const names = [...active.names];
      const chosen = active.scope.items.filter(item => active.names.has(item.name));
      entries = [
        { heading: `${names.length} 项` },
        { label: "复制链接", icon: <LinkIcon size={15} />, disabled: !chosen.some(item => !item.is_dir), run: () => void actions.copyLinks(dir, chosen.filter(item => !item.is_dir)) },
        ...(can(me, Perm.Share) ? [{ label: "分享", icon: <ShareNetworkIcon size={15} />, run: () => ui().openDialog({ kind: "share", dir, names }) }] : []),
        ...(can(me, Perm.Rename) && !isGuest(me) && library.has(dir) && actions.tmdbTargets(dir, chosen).length ? [{ label: "整理…", icon: <TextAaIcon size={15} />, run: () => ui().openDialog({ kind: "tmdb-rename", targets: actions.tmdbTargets(dir, chosen) }) }] : []),
        { label: "移动到…", icon: <ArrowsLeftRightIcon size={15} />, disabled: !can(me, Perm.Move), run: () => ui().openDialog({ kind: "transfer", mode: "move", dir, names }) },
        { label: "复制到…", icon: <CopyIcon size={15} />, disabled: !can(me, Perm.Copy), run: () => ui().openDialog({ kind: "transfer", mode: "copy", dir, names }) },
        "divider",
        { label: "删除", icon: <TrashIcon size={15} />, danger: true, disabled: !can(me, Perm.Remove), hint: "Del", run: () => ui().openDialog({ kind: "delete", dir, names }) },
      ];
    } else if (active?.scope.byName.has(obj.name)) {
      const path = join(dir, obj.name);
      entries = [
        { heading: obj.name },
        obj.is_dir
          ? { label: "打开", icon: <ArrowSquareOutIcon size={15} />, run: () => navigate(encodePath(path)) }
          : { label: "预览", icon: <ArrowSquareOutIcon size={15} />, run: () => ui().openViewer(dir, obj.name, null) },
        ...(obj.is_dir && !isGuest(me) ? [{ label: "强制刷新", icon: <ArrowClockwiseIcon size={15} />, hint: "重读网盘", run: () => void actions.reload(path, true, true) }] : []),
        ...(!obj.is_dir ? [
          { label: "下载", icon: <DownloadSimpleIcon size={15} />, run: () => actions.download(dir, obj) },
          { label: "复制链接", icon: <LinkIcon size={15} />, run: () => void actions.copyLinks(dir, [obj]) },
          ...(kindOf(obj) === "video" && !isGuest(me) ? [{ label: "找字幕…", icon: <SubtitlesIcon size={15} />, run: () => ui().openDialog({ kind: "subtitle-search", path }) }] : []),
        ] : []),
        ...(can(me, Perm.Share) ? [{ label: "分享", icon: <ShareNetworkIcon size={15} />, run: () => ui().openDialog({ kind: "share", dir, names: [obj.name] }) }] : []),
        // A folder is organized with 整理; its cover can always be picked by hand too (a match can be wrong).
        ...(obj.is_dir && !isGuest(me) && library.has(join(dir, obj.name))
          ? [{ label: "找字幕…", icon: <SubtitlesIcon size={15} />, run: () => ui().openDialog({ kind: "subtitle-search", path, isDir: true, title: obj.name }) }] : []),
        ...((obj.is_dir || kindOf(obj) === "video" || isFilm(obj)) && can(me, Perm.Rename) && !isGuest(me) && library.has(obj.is_dir ? path : dir) && actions.tmdbTargets(dir, [obj]).length
          ? [{ label: "整理…", icon: <TextAaIcon size={15} />, run: () => ui().openDialog({ kind: "tmdb-rename", targets: actions.tmdbTargets(dir, [obj]) }) }] : []),
        ...((obj.is_dir || isFilm(obj)) && !isGuest(me) && library.has(join(dir, obj.name))
          ? [{ label: "更换封面", icon: <FilmSlateIcon size={15} />, run: () => ui().openDialog({ kind: "poster", name: obj.name, dir }) }] : []),
        { label: "选择", icon: <CheckSquareIcon size={15} />, run: () => ui().toggle(dir, obj.name) },
        "divider",
        { label: "重命名", icon: <PencilSimpleIcon size={15} />, hint: "F2", disabled: !can(me, Perm.Rename), run: () => ui().openDialog({ kind: "rename", dir, obj }) },
        { label: "移动到…", icon: <ArrowsLeftRightIcon size={15} />, disabled: !can(me, Perm.Move), run: () => ui().openDialog({ kind: "transfer", mode: "move", dir, names: [obj.name] }) },
        { label: "复制到…", icon: <CopyIcon size={15} />, disabled: !can(me, Perm.Copy), run: () => ui().openDialog({ kind: "transfer", mode: "copy", dir, names: [obj.name] }) },
        { label: "属性", icon: <InfoIcon size={15} />, run: () => ui().openDialog({ kind: "info", dir, obj }) },
        "divider",
        { label: "删除", icon: <TrashIcon size={15} />, danger: true, hint: "Del", disabled: !can(me, Perm.Remove), run: () => ui().openDialog({ kind: "delete", dir, names: [obj.name] }) },
      ];
    }
    if (obj && active) {
      entries = entries.map(entry => entry === "divider" || "heading" in entry ? entry : {
        ...entry,
        run: () => {
          const current = readDirectorySelection(dir, active.scope);
          if (current?.scope.byName.has(obj.name) && (!batch || current.names === active.names)) entry.run();
        },
      });
    }
  }

  return <Menu open={!!menu && entries.length > 0} x={menu?.x ?? 0} y={menu?.y ?? 0} onClose={closeMenu} entries={entries} />;
}
