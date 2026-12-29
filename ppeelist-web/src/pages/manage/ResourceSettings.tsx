import { ArrowCounterClockwiseIcon, ArrowsClockwiseIcon, FolderSimpleIcon, MagnetIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../../lib/api";
import { useProfiles } from "../../stores/profiles";
import { useSession } from "../../stores/session";
import { useState } from "react";
import { resourceAdmin, type ProbeResult, type ResourceConfig, type ResourceSite } from "../../api/resources";
import { FolderPicker } from "../../components/Dialogs";
import { ErrorState } from "../../components/ErrorState";
import { Sheet } from "../../components/Sheet";
import { useLibraryScope } from "../../hooks/useLibraryScope";
import { toast } from "../../stores/toast";
import { Help } from "./Sections";
import { Select } from "../../components/Select";

/**
 * 资源搜索: on or off, the sites (a name and a search address with {q}), and
 * a check of how each site answers this server. Sites open in the person's own
 * browser, so a site behind a human check still works for them.
 */

const STATE: Record<ProbeResult["state"], { label: string; dot: string; hint: string }> = {
  ok: { label: "正常", dot: "bg-accent", hint: "服务器能直接访问" },
  challenge: { label: "有人机验证", dot: "bg-[#e8b04b]", hint: "网站在线，开着人机验证：浏览器打开可以用，服务器直接读取用不了" },
  down: { label: "打不开", dot: "bg-danger", hint: "网站没有响应，可能失效或换了域名" },
};

export function ResourceSettings() {
  const client = useQueryClient();
  const me = useSession(state => state.me);
  const profile = useProfiles(state => state.activeId);
  const queryKey = ["resource-admin", me?.id, profile];
  const draftKey = ["manage-drafts", me?.id, profile];
  type Drafts = Record<number, Record<string, string>>;
  type Edit = { base: ResourceConfig; value: ResourceConfig };
  const query = useQuery({ queryKey, queryFn: resourceAdmin.get });
  // The parent uses this same in-memory cache for dirty markers and unload protection.
  const [editState, setEditState] = useState<Edit | null>(() => {
    const cached = client.getQueryData<Drafts>(draftKey)?.[104]?.resource;
    return cached ? JSON.parse(cached) : null;
  });
  const saved = query.data?.config;
  const draft = editState?.value ?? saved;
  const remember = (next: Edit | null) => {
    setEditState(next);
    client.setQueryData<Drafts>(draftKey, previous => {
      const drafts = { ...previous };
      if (next) drafts[104] = { resource: JSON.stringify(next) };
      else delete drafts[104];
      return drafts;
    });
  };
  const setDraft = (value: ResourceConfig) => {
    const base = editState?.base ?? saved;
    if (base) remember(value === saved || JSON.stringify(value) === JSON.stringify(base) ? null : { base, value });
  };
  const [saving, setSaving] = useState(false);
  const [probe, setProbe] = useState<{ busy: boolean; results: ProbeResult[] }>({ busy: false, results: [] });
  const library = useLibraryScope();
  const [picking, setPicking] = useState(false);
  const [target, setTarget] = useState("/");
  const save = async (config: ResourceConfig, done: string): Promise<boolean> => {
    if (!saved || saving || probe.busy) return false;
    setProbe({ busy: false, results: [] });
    setSaving(true);
    try {
      const instant = config !== draft;
      const result = await resourceAdmin.save(instant ? config : {
        ...config, pansou_channels: config.pansou_channels?.flatMap(value => value.split(/\s+/)).filter(Boolean),
      }, instant ? saved : editState?.base ?? saved);
      await client.cancelQueries({ queryKey });
      if (me !== useSession.getState().me || profile !== useProfiles.getState().activeId) return false;
      const current = result.config;
      // Rebase only the instant fields. A concurrent site edit must still
      // conflict against the original site list on explicit save.
      if (instant && editState) {
        const flags = { enabled: current.enabled, manual_organize: current.manual_organize, folder: current.folder };
        remember({ base: { ...editState.base, ...flags }, value: { ...editState.value, ...flags } });
      } else remember(null);
      client.setQueryData(queryKey, result);
      void client.invalidateQueries({ queryKey: ["resources"] });
      toast.success(done);
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.code === 409) {
        toast.info("其他页面已修改同一项", "本页修改未保存。请先保留输入，再还原查看最新值。");
        void query.refetch();
      } else toast.error("没有保存", error);
      return false;
    }
    finally { setSaving(false); }
  };
  const runProbe = async (): Promise<void> => {
    setProbe({ results: [], busy: true });
    try { setProbe({ busy: false, results: (await resourceAdmin.probe()).results }); }
    catch (error) { setProbe({ busy: false, results: [] }); toast.error("检测失败", error); }
  };

  if (query.isError) return <ErrorState compact className="mt-8" error={query.error} onRetry={() => query.refetch()} />;
  if (!draft || !saved || !query.data) return <div className="skeleton mt-8 h-40 rounded-[var(--radius-sheet)]" />;
  const dirty = !!editState;
  const pansouOn = draft.builtin_pansou !== false;
  const btOn = draft.builtin_bt !== false;
  const channelsText = (draft.pansou_channels ?? []).join(",");
  const edit = (index: number, change: Partial<ResourceSite>): void =>
    setDraft({ ...draft, sites: draft.sites.map((site, i) => i === index ? { ...site, ...change } : site) });

  return (
    <fieldset className="min-w-0" disabled={saving}>
      <div className="flex items-center gap-3">
        <MagnetIcon size={21} weight="duotone" className="text-accent-text"/>
        <h3 className="flex-1 font-semibold">启用资源搜索</h3>
        <button type="button" role="switch" aria-checked={saved.enabled} aria-label="启用资源搜索" className="switch mt-1 shrink-0" disabled={saving || probe.busy}
          onClick={() => void save({ ...saved, enabled: !saved.enabled }, saved.enabled ? "已关闭资源搜索" : "已打开资源搜索")} />
      </div>

      {/* Where downloads go: each title gets a folder of its own name inside. */}
      <div className="mt-4 flex flex-col gap-3 rounded-[14px] p-3.5 hairline sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="font-medium">默认保存位置<Help label="默认保存位置">按片名和年份创建子目录。</Help></p>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex min-w-0 max-w-[16rem] items-center gap-1.5 truncate text-[13px]" title={saved.folder}>
            <FolderSimpleIcon size={16} weight="duotone" className="shrink-0 text-accent-text" />
            {saved.folder || <span className="text-faint">{library.paths[0] ? `影视库第一个目录（${library.paths[0]}）` : "未设置"}</span>}
          </span>
          <button className="btn btn-line h-9 px-3.5 text-[13px]" onClick={() => { setTarget(saved.folder || library.paths[0] || "/"); setPicking(true); }}>更改</button>
        </div>
      </div>
      {/* Downloads 找资源 sent: organized by the server once done, unless turned off. */}
      <div className="mt-2 flex items-center justify-between gap-4 rounded-[14px] p-3.5 hairline">
        <div className="min-w-0">
          <p className="font-medium">新片自动整理</p>
          <p className="mt-1 text-sm text-muted">会重命名新片、删除广告文件并精简目录。</p>
        </div>
        <button type="button" role="switch" aria-checked={!saved.manual_organize} aria-label="新片自动整理" className="switch shrink-0" disabled={saving || probe.busy}
          onClick={() => void save({ ...saved, manual_organize: !saved.manual_organize }, saved.manual_organize ? "新片会自动整理" : "新片不再自动整理")} />
      </div>
      <Sheet open={picking} onClose={() => setPicking(false)} width={520} title="默认保存位置"
        footer={<><button className="btn btn-ghost" onClick={() => setPicking(false)}>取消</button>
          <button className="btn btn-primary" disabled={saving || probe.busy} onClick={async () => { if (await save({ ...saved, folder: target }, "已保存默认保存位置")) setPicking(false); }}>保存到这里</button></>}>
        <FolderPicker start={saved.folder || library.paths[0] || "/"} value={target} onChange={setTarget} />
        <p className="mt-2 text-sm text-muted">{target}</p>
      </Sheet>

      {/* Built-in direct search engines: minimized PanSou + Cloudflare-free BT indexers */}
      <div className="mt-4 space-y-2 rounded-[14px] p-3.5 hairline">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="font-medium">内置盘搜</p>
          </div>
          <button type="button" role="switch" aria-checked={pansouOn} aria-label="启用内置盘搜" className="switch shrink-0"
            onClick={() => setDraft({ ...draft, builtin_pansou: !pansouOn })} />
        </div>
        {pansouOn && (
          <div className="grid gap-2 pt-1 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-sm text-muted">TG 频道（逗号分隔，留空使用默认值）</span>
              <input className="field h-9 font-mono text-[12px]" value={channelsText}
                placeholder="Lsp115, QukanMovie, vip115hot, Channel_Shares_115, gimy100"
                onChange={event => setDraft({ ...draft, pansou_channels: event.target.value.split(/[,，]/) })} />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm text-muted">PanSou API 地址（可选）</span>
              <input className="field h-9 font-mono text-[12px]" value={draft.pansou_url ?? ""}
                placeholder="留空则只用内置引擎"
                onChange={event => setDraft({ ...draft, pansou_url: event.target.value })} />
            </label>
          </div>
        )}
        <div className="flex items-center justify-between gap-4 border-t border-line pt-2.5">
          <div className="min-w-0">
            <p className="font-medium">内置免验证磁力直搜</p>
          </div>
          <button type="button" role="switch" aria-checked={btOn} aria-label="启用内置磁力直搜" className="switch shrink-0"
            onClick={() => setDraft({ ...draft, builtin_bt: !btOn })} />
        </div>
      </div>

      <h3 className="mt-6 font-semibold">搜索网站<Help label="搜索网站">搜索地址中的 {"{q}"} 会替换为片名，也可填写 Prowlarr 或 Jackett 的 Torznab 地址。</Help></h3>
      <ul className="mt-2 space-y-2">
        {draft.sites.map((site, index) => {
          const result = dirty ? undefined : probe.results.find(item => item.id === site.id);
          const state = result ? STATE[result.state] : null;
          return (
            <li key={site.id || index} className="rounded-[14px] p-3 hairline">
              <div className="flex flex-wrap items-center gap-2">
                <input className="field h-9 w-full shrink-0 text-[13px] sm:w-36" value={site.name} onChange={event => edit(index, { name: event.target.value })} aria-label="网站名称" placeholder="名称" />
                <input className="field h-9 min-w-0 flex-1 basis-full font-mono text-[12px] sm:basis-60" value={site.search} onChange={event => edit(index, { search: event.target.value })}
                  aria-label="搜索地址" placeholder="https://example.com/search/{q}" spellCheck={false} />
                <Select label="打开方式" className="h-9 min-w-0 flex-1 text-[13px] sm:w-[11.5rem] sm:flex-none" value={site.reader ?? ""}
                  options={[["", "浏览器打开"], ["torznab", "Torznab 直搜"], ["seedhub", "SeedHub 直搜"]] as const}
                  onChange={reader => edit(index, { reader })} />
                <button type="button" role="switch" aria-checked={site.enabled !== false} aria-label={`启用 ${site.name}`} className="switch shrink-0"
                  onClick={() => edit(index, { enabled: site.enabled === false })} />
                <button type="button" className="icon-btn size-9 hover:text-danger" aria-label={`删除 ${site.name}`} onClick={() => setDraft({ ...draft, sites: draft.sites.filter((_, i) => i !== index) })}><TrashIcon size={16} /></button>
              </div>
              {state && result && (
                <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted" title={result.message}>
                  <span className={`size-1.5 rounded-full ${state.dot}`} aria-hidden />
                  <span className="text-ink">{state.label}</span>{state.hint}{result.ms ? <span className="text-faint tabular">· {result.ms} ms</span> : null}
                  {result.message && result.state === "down" && <span className="text-faint">· {result.message}</span>}
                </p>
              )}
            </li>
          );
        })}
      </ul>

      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="btn btn-line h-9 px-3.5 text-[13px]" onClick={() => setDraft({ ...draft, sites: [...draft.sites, { id: "site-" + Date.now().toString(36) + "-" + draft.sites.length, name: "", search: "https://", enabled: true }] })}><PlusIcon size={15} />添加网站</button>
        <button type="button" className="btn btn-line h-9 px-3.5 text-[13px]" disabled={saving || probe.busy || dirty || !saved.sites.length} onClick={() => void runProbe()} title={dirty ? "先保存再检测" : undefined}>
          <ArrowsClockwiseIcon size={15} className={probe.busy ? "spin" : ""} />{probe.busy ? "检测中" : "检测网站"}
        </button>
        {!saved.sites.some(site => site.search.includes("seedhub")) && (
          <button type="button" className="btn btn-ghost h-9 px-3 text-[13px]" onClick={() => setDraft({ ...draft, sites: [...draft.sites, ...query.data.default] })}><ArrowCounterClockwiseIcon size={15} />加回 SeedHub</button>
        )}
        {dirty && (
          <>
            <span className="flex-1" />
            <button type="button" className="btn btn-ghost h-9 px-3 text-[13px]" disabled={saving || probe.busy} onClick={() => setDraft(saved)}>还原</button>
            <button type="button" className="btn btn-primary h-9 px-4 text-[13px]" disabled={saving || probe.busy} onClick={() => void save(draft, "已保存资源网站")}>{saving ? "保存中…" : "保存"}</button>
          </>
        )}
      </div>
    </fieldset>
  );
}
