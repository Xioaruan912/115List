import {
  ArrowsClockwiseIcon, BellSimpleIcon, BroomIcon, CheckIcon, FilmSlateIcon, WrenchIcon, FolderPlusIcon, FolderSimpleIcon, ImageIcon, KeyIcon, MagnifyingGlassIcon, PaperPlaneTiltIcon, PlugsConnectedIcon, TextAlignLeftIcon, XIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useState, type ReactNode } from "react";
import { danmakuAdmin, type DanmakuPatch } from "../../api/danmaku";
import { notifyAdmin, type NotifyPatch, type NotifyStatus } from "../../api/notify";
import { posterAdmin, posters, type PosterLanguage, type PosterSettings as Settings, type ReviewCategory, type ReviewGroup } from "../../api/posters";
import { subtitleAdmin } from "../../api/subtitles";
import { FolderPicker } from "../../components/Dialogs";
import { LibraryStrmSheet } from "../../components/LibraryStrmSheet";
import { Help, LibraryHeading, Metric, Panel, Row } from "./Sections";
import { ErrorState } from "../../components/ErrorState";
import { Sheet } from "../../components/Sheet";
import { reason } from "../../lib/errors";
import { formatBytes } from "../../lib/format";
import { spring } from "../../lib/motion";
import { toast } from "../../stores/toast";
import { useUi } from "../../stores/ui";

/**
 * Film posters (TMDB): on or off, the token (write-only, shown by its last four
 * characters), the language of titles and synopses, whether posters blur with
 * the covers, what was matched, and the names nothing was found for, each one a
 * click away from picking its poster by hand.
 */

const LANGUAGES: [PosterLanguage, string][] = [["zh-CN", "简体中文"], ["zh-TW", "繁體中文"], ["en-US", "English"], ["ja-JP", "日本語"]];

/**
 * 射手网 (assrt.net) token for the player's 在线搜索字幕: write-only like the
 * TMDB one, tested against the remaining quota.
 */
function safeTestError(error: unknown): string {
  const text = reason(error);
  return /https?:|token|secret|api[_-]?key|bearer|[a-z0-9_-]{24}/i.test(text)
    ? "连接失败，请检查服务地址和凭据" : text;
}

function SubtitleTokenRow() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["subtitle-admin"], queryFn: subtitleAdmin.get });
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [value, setValue] = useState("");
  const [state, setState] = useState<{ kind: "idle" | "busy" | "ok" | "bad"; text?: string }>({ kind: "idle" });
  const test = async (): Promise<void> => {
    setState({ kind: "busy" });
    try { const { quota } = await subtitleAdmin.test(); setState({ kind: "ok", text: `连接正常，本分钟还能查 ${quota} 次` }); }
    catch (error) { setState({ kind: "bad", text: safeTestError(error) }); }
  };
  if (query.isError) return <ErrorState compact error={query.error} onRetry={()=>query.refetch()}/>;
  if (query.isPending) return <div role="status" aria-label="读取中" className="skeleton my-3 h-16 rounded-xl"/>;
  const data = query.data;
  return (
    <>
      <Row title="射手网字幕令牌" status={data?.token_set?"已配置":"未配置"} hint={data?.token_set
        ? <>已设置，末尾 <span className="font-mono">{data.token_hint}</span>。播放器的字幕菜单里会出现「在线搜索字幕」。</>
        : <>在 <a className="underline" href="https://assrt.net/usercp.php" target="_blank" rel="noreferrer">assrt.net 用户面板</a> 免费注册后复制令牌。每分钟最多查 20 次。</>}>
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn btn-line h-9 px-3.5 text-[13px]" disabled={editing || saving || !data?.token_set || state.kind === "busy"} onClick={() => void test()}>
            {state.kind === "busy" ? <><ArrowsClockwiseIcon size={15} className="spin" />测试中</> : state.kind === "ok" ? <><CheckIcon size={15} weight="bold" className="text-accent-text" />连接正常</> : <><PlugsConnectedIcon size={15} />测试连接</>}
          </button>
          <button className="btn btn-line h-9 px-3.5 text-[13px]" disabled={saving || state.kind === "busy"} onClick={() => { setState({ kind: "idle" }); setEditing(open => !open); }}><KeyIcon size={15} />{data?.token_set ? "更换" : "填写"}</button>
        </div>
      </Row>
      <AnimatePresence initial={false}>
        {state.text && state.kind !== "busy" && (
          <motion.p key="state" className={`pb-4 text-[12.5px] ${state.kind === "bad" ? "text-danger" : "text-muted"}`} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>
            {state.kind === "bad" ? `连不上射手网：${state.text}` : state.text}
          </motion.p>
        )}
        {editing && (
          <motion.form key="form" className="flex gap-2 overflow-hidden pb-5" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={spring.soft}
            onSubmit={async event => {
              event.preventDefault();
              if (saving) return;
              setSaving(true);
              setState({ kind: "idle" });
              try {
                const out = await subtitleAdmin.set(value.trim());
                await client.cancelQueries({ queryKey: ["subtitle-admin"] });
                client.setQueryData(["subtitle-admin"], out);
                void client.invalidateQueries({ queryKey: ["subtitles-online"] });
                toast.success(value.trim() ? "已保存字幕令牌" : "已移除字幕令牌");
                setValue(""); setEditing(false);
                if (out.token_set) void test();
              } catch (error) { toast.error("没有保存", error); }
              finally { setSaving(false); }
            }}>
            <input className="field font-mono text-[12.5px]" type="password" autoComplete="off" spellCheck={false} placeholder="粘贴令牌（留空保存即移除）" value={value} onChange={event => setValue(event.target.value)} autoFocus />
            <button className="btn btn-primary shrink-0">保存</button>
          </motion.form>
        )}
      </AnimatePresence>
    </>
  );
}

function DanmakuSettingsSection() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["danmaku-admin"], queryFn: danmakuAdmin.get });
  const [editing, setEditing] = useState(false);
  const [customUrl, setCustomUrl] = useState("");
  const [appId, setAppId] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [testState, setTestState] = useState<{ kind: "idle" | "busy" | "ok" | "bad"; text?: string }>({ kind: "idle" });

  const st = query.data;
  const apply = async (patch: DanmakuPatch, okText: string): Promise<boolean> => {
    if (saving || testState.kind === "busy") return false;
    setTestState({ kind: "idle" });
    setSaving(true);
    try {
      const next = await danmakuAdmin.save(patch);
      await client.cancelQueries({ queryKey: ["danmaku-admin"] });
      client.setQueryData(["danmaku-admin"], next);
      toast.success(okText);
      return true;
    } catch (error) {
      toast.error("保存弹幕配置失败", error);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const runTest = async () => {
    setTestState({ kind: "busy" });
    try {
      const res = await danmakuAdmin.test();
      setTestState({ kind: "ok", text: res.message });
    } catch (error) {
      setTestState({ kind: "bad", text: safeTestError(error) });
    }
  };

  if (query.isError) return <ErrorState compact error={query.error} onRetry={()=>query.refetch()}/>;
  if (query.isPending) return <div role="status" aria-label="读取中" className="skeleton my-3 h-16 rounded-xl"/>;
  return (
    <>
      <Row
        title="内置弹幕服务" status={st?.custom_api_url?"自定义源":st?.bilibili_enabled?"已接入哔哩哔哩":undefined}
        hint={st
          ? [
              st.custom_api_url ? "已接自定义聚合源" : "",
              st.dandan_app_id && st.dandan_secret_set ? `弹弹play (${st.dandan_secret_hint})` : "",
              st.bilibili_enabled ? "内置 B 站弹幕源" : "",
            ].filter(Boolean).join(" · ") || "仅本地与家庭弹幕"
          : "自动为影视库与番剧匹配在线弹幕，支持 B 站、弹弹play 与开源 danmu_api 聚合源。"}
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn btn-line h-9 px-3.5 text-[13px]"
            disabled={editing || saving || testState.kind === "busy"}
            onClick={() => void runTest()}
          >
            {testState.kind === "busy" ? <><ArrowsClockwiseIcon size={15} className="spin" />测试中</> : <><PlugsConnectedIcon size={15} />测试连接</>}
          </button>
          <button
            type="button"
            className="btn btn-line h-9 px-3.5 text-[13px]"
            disabled={saving || testState.kind === "busy"}
            onClick={() => {
              setTestState({ kind: "idle" });
              setCustomUrl(st?.custom_api_url ?? "");
              setAppId(st?.dandan_app_id ?? "");
              setAppSecret("");
              setEditing(v => !v);
            }}
          >
            <KeyIcon size={15} />配置弹幕源
          </button>
          <button
            type="button"
            role="switch"
            disabled={!st || saving || testState.kind === "busy"}
            aria-checked={!!st?.enabled}
            aria-label="内置弹幕服务"
            className="switch"
            onClick={() => st && void apply({ enabled: !st.enabled }, st.enabled ? "已关闭在线弹幕" : "已开启内置弹幕")}
          />
        </div>
      </Row>
      <AnimatePresence initial={false}>
        {testState.text && testState.kind !== "busy" && (
          <motion.p key="dm-test" className={`pb-4 text-[12.5px] ${testState.kind === "bad" ? "text-danger" : "text-muted"}`} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>
            {testState.text}
          </motion.p>
        )}
        {editing && (
          <motion.form
            key="dm-form"
            className="space-y-3 overflow-hidden pb-5"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={spring.soft}
            onSubmit={async e => {
              e.preventDefault();
              const patch: DanmakuPatch = {
                custom_api_url: customUrl.trim(),
                dandan_app_id: appId.trim(),
              };
              if (appSecret.trim()) patch.dandan_app_secret = appSecret.trim();
              const ok = await apply(patch, "已保存弹幕源设置");
              if (ok) {
                setAppSecret("");
                setEditing(false);
              }
            }}
          >
            <div className="grid gap-2.5 sm:grid-cols-2">
              <label className="block space-y-1 sm:col-span-2">
                <span className="text-[12px] text-muted">自定义 danmu_api 聚合地址（兼容弹弹play v2，可覆盖爱优腾芒/B站）</span>
                <input className="field font-mono text-[12.5px]" type="url" placeholder="https://danmu.example.com" value={customUrl} onChange={e => setCustomUrl(e.target.value)} />
              </label>
              <label className="block space-y-1">
                <span className="text-[12px] text-muted">弹弹play AppId（可选）</span>
                <input className="field font-mono text-[12.5px]" type="text" placeholder="选填" value={appId} onChange={e => setAppId(e.target.value)} />
              </label>
              <label className="block space-y-1">
                <span className="text-[12px] text-muted">弹弹play AppSecret（留空保持原密钥）</span>
                <input className="field font-mono text-[12.5px]" type="password" autoComplete="off" placeholder={st?.dandan_secret_set ? `已保存 (${st.dandan_secret_hint})` : "选填"} value={appSecret} onChange={e => setAppSecret(e.target.value)} />
              </label>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="flex cursor-pointer items-center gap-2 text-[12.5px] text-muted">
                <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={!!st?.bilibili_enabled} onChange={e => void apply({ bilibili_enabled: e.target.checked }, e.target.checked ? "已开启内置多平台弹幕源" : "已关闭内置多平台弹幕源")} />
                启用内置多平台弹幕源（B站 / 人人美剧 / 爱奇艺 / 腾讯 / 弹弹play）
              </label>
              <button type="submit" disabled={saving} className="btn btn-primary h-9 px-4 text-[13px]">保存</button>
            </div>
          </motion.form>
        )}
      </AnimatePresence>
    </>
  );
}

function AutoSubtitleAndNotifySection() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["notify-admin"], queryFn: notifyAdmin.get });
  const subQuery = useQuery({ queryKey: ["subtitle-admin"], queryFn: subtitleAdmin.get });
  const [editing, setEditing] = useState(false);
  const [barkUrl, setBarkUrl] = useState("");
  const [tgToken, setTgToken] = useState("");
  const [tgChat, setTgChat] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const st: NotifyStatus | undefined = query.data;
  const apply = async (patch: NotifyPatch, okText: string): Promise<boolean> => {
    if (saving || testing) return false;
    setSaving(true);
    try {
      const next = await notifyAdmin.save(patch);
      await client.cancelQueries({ queryKey: ["notify-admin"] });
      client.setQueryData(["notify-admin"], next);
      toast.success(okText);
      return true;
    } catch (error) {
      toast.error("保存失败", error);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const runTest = async (): Promise<void> => {
    setTesting(true);
    try {
      await notifyAdmin.test();
      toast.success("测试消息已发送");
    } catch (error) {
      toast.error("发送测试消息失败", safeTestError(error));
    } finally {
      setTesting(false);
    }
  };

  const openEditor = () => {
    setBarkUrl("");
    setTgToken("");
    setTgChat(st?.telegram_chat_id ?? "");
    setWebhookUrl("");
    setEditing(v => !v);
  };

  const channelSummary = [
    st?.bark_set ? `Bark (${st.bark_hint})` : "",
    st?.telegram_set ? `Telegram (${st.telegram_chat_id})` : "",
    st?.webhook_set ? `Webhook (${st.webhook_hint})` : "",
  ].filter(Boolean).join(" · ");

  if (query.isError) return <ErrorState compact error={query.error} onRetry={()=>query.refetch()}/>;
  if (query.isPending) return <div role="status" aria-label="读取中" className="skeleton my-3 h-16 rounded-xl"/>;
  return (
    <>
      <Row
        title="自动匹配中文字幕" status={subQuery.isError ? "字幕配置读取失败" : subQuery.data && !subQuery.data.token_set?"请先配置射手网令牌":undefined}
        hint={!subQuery.isSuccess ? undefined : subQuery.data?.token_set
          ? "追番或自动整理完成新影片后，若同目录缺少中文字幕，后台低频自动匹配并保存最优双语/简中字幕。"
          : "需先在上方填写射手网字幕令牌后生效。"}
      >
        <button
          type="button"
          role="switch"
          disabled={!st || saving || testing || !subQuery.isSuccess}
          aria-checked={!!st?.auto_subtitle}
          aria-label="入库自动配齐中文字幕"
          className="switch"
          onClick={() => st && void apply({ auto_subtitle: !st.auto_subtitle }, st.auto_subtitle ? "已关闭自动配字幕" : "已开启入库自动配字幕")}
        />
      </Row>

      <Row
        title="消息推送" status={channelSummary || "未配置渠道"}
        hint={channelSummary
          ? `已配置：${channelSummary}。在追剧新集就绪、想看蹲守命中或 115 状态异常时推送手机通知。`
          : "支持 iOS Bark、Telegram Bot 与飞书/钉钉/通用 Webhook，仅在关键入库或网盘异常时提醒。"}
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn btn-line h-9 px-3.5 text-[13px]"
            disabled={editing || saving || testing || (!st?.bark_set && !st?.telegram_set && !st?.webhook_set)}
            onClick={() => void runTest()}
          >
            <PaperPlaneTiltIcon size={15} />
            <span>{testing ? "发送中…" : "发送测试"}</span>
          </button>
          <button type="button" className="btn btn-line h-9 px-3.5 text-[13px]" onClick={openEditor}>
            <BellSimpleIcon size={15} />
            <span>{editing ? "收起配置" : "配置通道"}</span>
          </button>
          <button
            type="button"
            role="switch"
            disabled={!st || saving || testing}
            aria-checked={!!st?.enabled}
            aria-label="启用消息推送"
            className="switch ml-1"
            onClick={() => st && void apply({ enabled: !st.enabled }, st.enabled ? "已关闭消息推送" : "已启用消息推送")}
          />
        </div>
      </Row>

      <AnimatePresence initial={false}>
        {editing && st && (
          <motion.form
            key="notify-form"
            className="space-y-4 overflow-hidden pb-5"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={spring.soft}
            onSubmit={async event => {
              event.preventDefault();
              const patch: NotifyPatch = {
                telegram_chat_id: tgChat.trim(),
              };
              if (barkUrl.trim()) patch.bark_url = barkUrl.trim();
              if (tgToken.trim()) patch.telegram_bot_token = tgToken.trim();
              if (webhookUrl.trim()) patch.webhook_url = webhookUrl.trim();
              if (await apply(patch, "已保存推送通道配置")) setEditing(false);
            }}
          >
            <div className="flex flex-wrap gap-2">
              {([
                ["on_organize", "新片与追剧入库", st.on_organize],
                ["on_wishlist", "想看蹲守命中", st.on_wishlist],
                ["on_cookie_alert", "115 连接异常预警", st.on_cookie_alert],
              ] as const).map(([key, label, active]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => void apply({ [key]: !active }, `已${active ? "关闭" : "开启"}${label}`)}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] transition-colors ${active ? "bg-accent text-accent-ink font-medium" : "bg-surface text-muted hairline hover:text-ink"}`}
                >
                  {active && <CheckIcon size={12} weight="bold" />}
                  <span>{label}</span>
                </button>
              ))}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-[12.5px] text-muted">Bark 推送地址 {st.bark_set ? `(${st.bark_hint})` : ""}</span>
                <input
                  className="field font-mono text-[12.5px]"
                  type="url"
                  placeholder={st.bark_set ? "留空保持现有地址，输入新地址覆盖" : "https://api.day.app/你的Key"}
                  value={barkUrl}
                  onChange={e => setBarkUrl(e.target.value)}
                />
              </label>
              <label className="space-y-1">
                <span className="text-[12.5px] text-muted">Webhook 地址 {st.webhook_set ? `(${st.webhook_hint})` : ""}</span>
                <input
                  className="field font-mono text-[12.5px]"
                  type="url"
                  placeholder={st.webhook_set ? "留空保持现有地址" : "飞书 / 钉钉 / 通用 Webhook URL"}
                  value={webhookUrl}
                  onChange={e => setWebhookUrl(e.target.value)}
                />
              </label>
              <label className="space-y-1">
                <span className="text-[12.5px] text-muted">Telegram Bot Token {st.telegram_set ? `(${st.telegram_token_hint})` : ""}</span>
                <input
                  className="field font-mono text-[12.5px]"
                  type="password"
                  autoComplete="off"
                  placeholder={st.telegram_set ? "留空保持现有 Token" : "123456:ABC..."}
                  value={tgToken}
                  onChange={e => setTgToken(e.target.value)}
                />
              </label>
              <label className="space-y-1">
                <span className="text-[12.5px] text-muted">Telegram Chat ID</span>
                <input
                  className="field font-mono text-[12.5px]"
                  type="text"
                  placeholder="例如 123456789"
                  value={tgChat}
                  onChange={e => setTgChat(e.target.value)}
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-2">
                {st.bark_set && (
                  <button type="button" className="btn btn-ghost h-8 px-2.5 text-[12px] text-danger" onClick={() => void apply({ bark_url: "" }, "已清空 Bark 地址")}>
                    清空 Bark
                  </button>
                )}
                {st.telegram_set && (
                  <button type="button" className="btn btn-ghost h-8 px-2.5 text-[12px] text-danger" onClick={() => void apply({ telegram_bot_token: "", telegram_chat_id: "" }, "已清空 Telegram")}>
                    清空 Telegram
                  </button>
                )}
                {st.webhook_set && (
                  <button type="button" className="btn btn-ghost h-8 px-2.5 text-[12px] text-danger" onClick={() => void apply({ webhook_url: "" }, "已清空 Webhook")}>
                    清空 Webhook
                  </button>
                )}
              </div>
              <button type="submit" disabled={saving} className="btn btn-primary h-9 px-4 text-[13px]">
                {saving ? "保存中…" : "保存推送设置"}
              </button>
            </div>
          </motion.form>
        )}
      </AnimatePresence>
    </>
  );
}


export function PlaybackSettings(){
  return <section className="manage-panel manage-services">
    <SubtitleTokenRow />
    <DanmakuSettingsSection />
    <AutoSubtitleAndNotifySection />
  </section>
}

/** A button that asks once more before doing something it cannot undo. */
function SureButton({ label, sure, icon, onRun, disabled }: { label: string; sure: string; icon: ReactNode; onRun: () => Promise<void>; disabled?: boolean }) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <button className={`btn h-9 px-3.5 text-[13px] ${armed ? "btn-danger" : "btn-line"}`} disabled={disabled || busy}
      onBlur={() => setArmed(false)}
      onClick={async () => {
        if (!armed) { setArmed(true); return; }
        setBusy(true);
        try { await onRun(); } finally { setBusy(false); setArmed(false); }
      }}>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span key={armed ? "sure" : "ask"} className="inline-flex items-center gap-1.5" initial={{ y: 10, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -10, opacity: 0 }} transition={spring.snappy}>
          {busy ? <ArrowsClockwiseIcon size={15} className="spin" /> : icon}{armed ? sure : label}
        </motion.span>
      </AnimatePresence>
    </button>
  );
}

/**
 * Where posters are wanted. Each path covers its subfolders; "/" is everywhere.
 * Add a folder by browsing to it, drop one with ×, or edit them all as lines.
 */
function PathsEditor({ paths, onSave }: { paths: string[]; onSave: (paths: string[]) => Promise<boolean> }) {
  const [lines, setLines] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [target, setTarget] = useState("/");
  return (
    <div className="py-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium">生效目录<Help label="生效目录">包含子目录。未选中的文件夹仅显示普通文件。</Help></p>
        </div>
        <div className="flex shrink-0 gap-2">
          <button className="btn btn-line h-9 px-3.5 text-[13px]" onClick={() => { setTarget("/"); setPicking(true); }}><FolderPlusIcon size={15} />添加目录</button>
          <button className="btn btn-ghost h-9 px-3 text-[13px]" onClick={() => setLines(lines === null ? paths.join("\n") : null)}><TextAlignLeftIcon size={15} />{lines === null ? "按行编辑" : "收起"}</button>
        </div>
      </div>
      <AnimatePresence initial={false} mode="wait">
        {lines === null ? (
          <motion.ul key="chips" className="mt-3 flex flex-wrap gap-2" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <AnimatePresence initial={false}>
              {paths.map(path => (
                <motion.li key={path} layout initial={{ opacity: 0, scale: 0.7 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.6, transition: { duration: 0.16 } }} transition={spring.pop}
                  className="manage-path inline-flex items-center gap-1.5 rounded-xl bg-accent-soft py-1.5 pl-3 pr-1.5 text-[13px] font-medium">
                  <FolderSimpleIcon size={14} weight="fill" className="text-accent-text" />
                  <span className="font-mono text-[12.5px]">{path === "/" ? "/（全部）" : path}</span>
                  <button className="grid size-6 place-items-center rounded-full text-muted transition-colors hover:bg-[var(--hover)] hover:text-ink" aria-label={`移除 ${path}`}
                    onClick={() => void onSave(paths.filter(item => item !== path))}><XIcon size={12} weight="bold" /></button>
                </motion.li>
              ))}
            </AnimatePresence>
            {!paths.length && <li className="text-[13px] text-danger">没有目录：影视库现在哪里都不生效。</li>}
          </motion.ul>
        ) : (
          <motion.div key="lines" className="mt-3" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={spring.soft}>
            <textarea className="field font-mono text-[12.5px]" rows={Math.min(10, Math.max(3, lines.split("\n").length + 1))} value={lines} spellCheck={false}
              onChange={event => setLines(event.target.value)} placeholder={"/115/我要看\n/115/剧集"} aria-label="生效目录，一行一个" />
            <div className="mt-2 flex items-center justify-between gap-3">
              <span className="text-[12px] text-faint">一行一个路径，子文件夹自动包含。</span>
              <button className="btn btn-primary h-9 px-4 text-[13px]" onClick={async () => {
                if (await onSave(lines.split("\n").map(line => line.trim()).filter(Boolean))) setLines(null);
              }}>保存</button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <Sheet open={picking} onClose={() => setPicking(false)} width={520} title="选一个文件夹"
        footer={<><button className="btn btn-ghost" onClick={() => setPicking(false)}>取消</button>
          <button className="btn btn-primary" disabled={paths.includes(target)} onClick={async () => { if (await onSave([...paths.filter(path => path !== "/" || target === "/"), target])) setPicking(false); }}>
            {target === "/" ? "用全部" : "加入这个目录"}
          </button></>}>
        <FolderPicker start="/" value={target} onChange={setTarget} />
        <p className="mt-3 truncate font-mono text-[12.5px] text-muted">{target}</p>
      </Sheet>
    </div>
  );
}

const REASON_LABEL: Record<string, string> = {
  "subtitle-or-title-mismatch": "副标题与父剧不一致",
  "season1-year-conflict": "第一季年份与父剧冲突",
  "collection-marker": "合集目录",
  "known-category-shelf": "分类书架目录",
  "single-episode-tag": "单集条目",
  "work-default": "未在 TMDB 匹配到作品",
};

function formatReviewReason(reason?: string): string {
  if (!reason) return "";
  return REASON_LABEL[reason] ?? reason;
}

export default function PosterSettings() {
  const client = useQueryClient();
  const [saving, setSaving] = useState(false);
  const query = useQuery({ enabled: !saving, queryKey: ["poster-settings"], queryFn: posterAdmin.get, refetchInterval: q => (q.state.data?.stats.pending ? 2500 : false) });
  const [editingToken, setEditingToken] = useState(false);
  const [token, setToken] = useState("");
  const [strmOpen, setStrmOpen] = useState(false);
  const [reviewTab, setReviewTab] = useState<"all" | ReviewCategory>("all");
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [reconciling, setReconciling] = useState(false);
  const [test, setTest] = useState<{ state: "idle" | "busy" | "ok" | "bad"; message?: string }>({ state: "idle" });

  const apply = (next: Settings): void => {
    // Cancellation reverts the in-flight read synchronously before publishing the write.
    void client.cancelQueries({ queryKey: ["poster-settings"] });
    client.setQueryData(["poster-settings"], next);
    void client.invalidateQueries({ queryKey: ["library"] });
    void client.invalidateQueries({ queryKey: ["posters"] });
  };
  const save = async (change: Parameters<typeof posterAdmin.save>[0], done: string): Promise<boolean> => {
    if (saving || test.state === "busy") return false;
    setSaving(true);
    setTest({ state: "idle" });
    try {
      apply(await posterAdmin.save(change));
      if (change.config) void client.invalidateQueries({ queryKey: ["library-scope"] });
      toast.success(done);
      return true;
    } catch (error) { toast.error("没有保存", error); return false; }
    finally { setSaving(false); }
  };
  const runTest = async (): Promise<void> => {
    setTest({ state: "busy" });
    try { await posterAdmin.test(); setTest({ state: "ok" }); }
    catch (error) { setTest({ state: "bad", message: safeTestError(error) }); }
  };

  if (query.isPending) return <div className="space-y-3">{[0, 1, 2, 3].map(i => <div key={i} className="skeleton h-20 rounded-xl" />)}</div>;
  if (query.isError) return <ErrorState className="overflow-x-clip" error={query.error} onRetry={() => query.refetch()} />;
  const data = query.data;
  const { config, stats } = data;
  const unmatched = stats.unmatched ?? [];
  const review = stats.review;
  const reviewGroups = review?.groups ?? [];
  const actionableCount = review ? review.counts.actionable : stats.none;
  const visibleGroups = reviewGroups.filter(g => (reviewTab === "all" ? g.category !== "ignored" : g.category === reviewTab));

  const REVIEW_TABS: { key: "all" | ReviewCategory; label: string; count: number }[] = review ? [
    { key: "all", label: "全部待处理", count: review.counts.actionable },
    { key: "unmatched_work", label: "未匹配作品", count: review.counts.unmatched_work },
    { key: "suspect_match", label: "疑似错误匹配", count: review.counts.suspect_match },
    { key: "season_conflict", label: "季度归属异常", count: review.counts.season_conflict },
    { key: "unrecognized_episode", label: "无法识别的单集", count: review.counts.unrecognized_episode },
    { key: "collection_group", label: "分组与合集目录", count: review.counts.collection_group },
    { key: "ignored", label: "已忽略项目", count: review.counts.ignored },
  ] : [];

  const resolveGroup = async (group: ReviewGroup, action: "ignore" | "unignore" | "set_role" | "retry", role?: "collection_dir" | "aux_dir") => {
    setSaving(true);
    try {
      const res = await posterAdmin.resolve({
        targets: group.items.map(i => ({ dir: i.dir, name: i.name })),
        action,
        role,
      });
      apply(res.settings);
      toast.success(
        action === "ignore" ? "已移入忽略列表"
          : action === "unignore" ? "已恢复待处理"
          : action === "set_role" ? "已更新目录类型"
          : "已重新加入匹配队列",
      );
    } catch (error) {
      toast.error("操作失败", error);
    } finally { setSaving(false); }
  };
  const reset = async (kind: "none" | "auto" | "images") => {
    setSaving(true);
    try {
      const result = await posterAdmin.reset(kind);
      apply(result.settings);
      return result;
    } finally { setSaving(false); }
  };

  return (

    <fieldset className="manage-stack min-w-0" disabled={saving || test.state === "busy"}>
      <LibraryHeading label="启用影视库" help="按文件名和目录名从 TMDB 匹配电影和剧集，仅对下方目录生效。" enabled={config.enabled}
        toggle={()=>void save({config:{...config,enabled:!config.enabled}},config.enabled?"已关闭影视库":"已打开影视库")}>
        <Metric label="已匹配">{stats.matched}</Metric>
        <Metric label="手动指定">{stats.manual}</Metric>
        <Metric label="待处理">{actionableCount}</Metric>
        <Metric label="图片缓存">{stats.images} <span className="ml-2 text-sm font-normal text-muted">{formatBytes(stats.image_bytes)}</span></Metric>
      </LibraryHeading>
      <AnimatePresence>
        {stats.pending > 0 && (
          <motion.p className="mt-3 flex items-center gap-2 text-[12.5px] text-muted" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>
            <span className="loader-bars scale-50" aria-hidden><i /><i /><i /><i /></span>还在后台匹配 {stats.pending} 个名字
          </motion.p>
        )}
      </AnimatePresence>

      <Panel title="目录与识别" icon={FilmSlateIcon}>
        <PathsEditor paths={config.paths ?? ["/"]} onSave={paths => save({ config: { ...config, paths } }, "已保存生效目录")} />
        <Row title="TMDB 令牌" status={data.token_set?"已配置"+(data.token_hint?" · "+data.token_hint:""):"未配置"} hint={data.token_set ? <>已设置，末尾 <span className="font-mono">{data.token_hint}</span>。只存在服务器上，不会再显示。</> : "在 themoviedb.org 的 设置 › API 里申请，填「API 读取访问令牌」或 API 密钥都行。"}>
          <div className="flex flex-wrap items-center gap-2">
            <button className="btn btn-line h-9 px-3.5 text-[13px]" disabled={editingToken || saving || !data.token_set || test.state === "busy"} onClick={() => void runTest()}>
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span key={test.state} className="inline-flex items-center gap-1.5" initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.6, opacity: 0 }} transition={spring.pop}>
                  {test.state === "busy" ? <><ArrowsClockwiseIcon size={15} className="spin" />测试中</>
                    : test.state === "ok" ? <><CheckIcon size={15} weight="bold" className="text-accent-text" />连接正常</>
                    : <><PlugsConnectedIcon size={15} />测试连接</>}
                </motion.span>
              </AnimatePresence>
            </button>
            <button className="btn btn-line h-9 px-3.5 text-[13px]" disabled={saving || test.state === "busy"} onClick={() => { setTest({ state: "idle" }); setEditingToken(open => !open); }}><KeyIcon size={15} />{data.token_set ? "更换" : "填写"}</button>
          </div>
        </Row>
        <AnimatePresence initial={false}>
          {test.state === "bad" && (
            <motion.p key="bad" className="pb-4 text-[12.5px] text-danger" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>
              连不上 TMDB：{test.message}
            </motion.p>
          )}
          {editingToken && (
            <motion.form key="token" className="flex gap-2 overflow-hidden pb-5" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={spring.soft}
              onSubmit={async event => {
                event.preventDefault();
                if (!token.trim()) return;
                if (await save({ token: token.trim() }, "已保存令牌")) { setToken(""); setEditingToken(false); void runTest(); }
              }}>
              <input className="field font-mono text-[12.5px]" type="password" autoComplete="off" spellCheck={false} placeholder="粘贴新的令牌" value={token} onChange={event => setToken(event.target.value)} autoFocus />
              <button className="btn btn-primary shrink-0" disabled={!token.trim()}>保存</button>
            </motion.form>
          )}
        </AnimatePresence>
        <Row title="资料语言" hint="片名和简介用哪种语言。换了以后会重新匹配（手动选的保留）。">
          <div className="grid grid-cols-4 rounded-[12px] bg-surface p-1 hairline" role="radiogroup" aria-label="资料语言">
            {LANGUAGES.map(([value, label]) => {
              const active = config.language === value;
              return (
                <button key={value} type="button" role="radio" aria-checked={active}
                  className={`relative h-8 rounded-[9px] px-3 touch:h-10 text-[12.5px] font-medium transition-colors ${active ? "text-ink" : "text-muted hover:text-ink"}`}
                  onClick={() => { if (!active) void save({ config: { ...config, language: value } }, `已改为${label}`); }}>
                  {active && <motion.span layoutId="poster-language" className="absolute inset-0 rounded-[9px] bg-raised" style={{ boxShadow: "var(--shadow-lift)" }} transition={spring.pop} />}
                  <span className="relative">{label}</span>
                </button>
              );
            })}
          </div>
        </Row>

        <Row title="同步模糊海报" hint="打开「模糊封面」时，海报和剧照也先模糊，悬停或长按才清楚。海报是公开图片，默认不模糊。">
          <button type="button" role="switch" aria-checked={config.blur} aria-label="海报也跟着封面模糊" className="switch"
            onClick={() => void save({ config: { ...config, blur: !config.blur } }, config.blur ? "海报不再模糊" : "海报会跟着封面模糊")} />
        </Row>
      </Panel>
      <Panel title="识别待处理" icon={ImageIcon} fold summary={`${actionableCount} 项`}>
        {review ? (
          <div className="space-y-4 py-4">
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="待处理分类">
              {REVIEW_TABS.map(tab => {
                const active = reviewTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setReviewTab(tab.key)}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] tabular transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                      active ? "bg-accent text-accent-ink font-medium" : "bg-surface text-muted hairline hover:text-ink"
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span className={active ? "opacity-80" : "text-faint"}>{tab.count}</span>
                  </button>
                );
              })}
            </div>

            {visibleGroups.length === 0 ? (
              <p className="py-3 text-[13.5px] text-muted">
                {reviewTab === "ignored" ? "暂无已忽略项目" : "暂无待处理条目"}
              </p>
            ) : (
              <div className="space-y-2.5">
                {visibleGroups.map(group => {
                  const expanded = !!expandedGroups[group.id];
                  return (
                    <div key={group.id} className="rounded-[14px] bg-surface p-3.5 hairline">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[14px] font-medium text-ink">{group.title}</p>
                          <p className="mt-0.5 truncate text-[12.5px] text-muted tabular">{group.subtitle}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {group.items.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setExpandedGroups(prev => ({ ...prev, [group.id]: !prev[group.id] }))}
                              className="btn btn-ghost h-8 px-2.5 text-[12.5px]"
                            >
                              {expanded ? "收起详情" : "查看详情"}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => useUi.getState().openDialog({ kind: "poster", name: group.name, dir: group.dir })}
                            className="btn btn-line h-8 px-3 text-[12.5px]"
                          >
                            修正归属
                          </button>
                          {group.category !== "ignored" && group.category !== "collection_group" && (
                            <button
                              type="button"
                              onClick={() => void resolveGroup(group, "set_role", "collection_dir")}
                              className="btn btn-ghost h-8 px-2.5 text-[12.5px]"
                            >
                              设为合集
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void resolveGroup(group, group.category === "ignored" ? "unignore" : "ignore")}
                            className="btn btn-ghost h-8 px-2.5 text-[12.5px] text-muted hover:text-ink"
                          >
                            {group.category === "ignored" ? "恢复" : "忽略"}
                          </button>
                        </div>
                      </div>
                      {expanded && (
                        <ul className="mt-3 space-y-1.5 border-t border-[var(--line)] pt-2.5 text-[12px] text-muted">
                          {group.items.map(item => (
                            <li key={`${item.dir}/${item.name}`} className="flex flex-wrap items-center justify-between gap-2">
                              <span className="min-w-0 truncate font-mono text-[11.5px] text-ink">
                                {item.dir}/{item.name}
                              </span>
                              {item.reason && <span className="shrink-0 text-[11.5px] text-faint">{formatReviewReason(item.reason)}</span>}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : unmatched.length===0?<p className="py-4 text-muted">暂无待处理的影片</p>:
        <motion.ul className="py-4 flex flex-wrap gap-2" initial="hidden" animate="shown" variants={{ shown: { transition: { staggerChildren: 0.02 } } }}>
          <AnimatePresence initial={false}>
            {unmatched.map(name => (
              <motion.li key={name} layout variants={{ hidden: { opacity: 0, scale: 0.8, y: 8 }, shown: { opacity: 1, scale: 1, y: 0, transition: spring.pop } }}
                exit={{ opacity: 0, scale: 0.6, transition: { duration: 0.18 } }}
                className="group inline-flex max-w-full sm:max-w-[22rem] items-center rounded-full bg-surface text-[13px] hairline transition-colors hover:bg-accent-soft">
                <button className="inline-flex min-w-0 items-center gap-1.5 py-1.5 pl-3 pr-1" onClick={() => useUi.getState().openDialog({ kind: "poster", name })} title={`给「${name}」挑海报`}>
                  <span className="truncate">{name}</span>
                  <ImageIcon size={14} className="shrink-0 text-faint transition-colors group-hover:text-accent-text" />
                </button>
                <button className="mr-1 grid size-6 shrink-0 place-items-center rounded-full text-faint transition-colors hover:bg-[var(--hover)] hover:text-ink" aria-label={`「${name}」不用海报`}
                  onClick={async () => {
                    try {
                      await posters.set(name, null);
                      void client.invalidateQueries({ queryKey: ["poster-settings"] });
                      void client.invalidateQueries({ queryKey: ["posters"] });
                    } catch (error) { toast.error("没有改成", error); }
                  }}>
                  <XIcon size={12} weight="bold" />
                </button>
              </motion.li>
            ))}
          </AnimatePresence>
        </motion.ul>
        }
      </Panel>
      <Panel title="重新匹配、缓存与导出" icon={WrenchIcon} fold>
        <Row title="历史缓存审计与修复" hint="自动清理附属字幕目录、修正衍生剧误继承与合集误配，不影响手动指定结果。">
          <button
            type="button"
            disabled={reconciling}
            className="btn btn-line h-9 px-3.5 text-[13px]"
            onClick={async () => {
              setReconciling(true);
              setSaving(true);
              try {
                const res = await posterAdmin.reconcile(false);
                apply(res.settings);
                toast.success(`已审计 ${res.report.total} 条，修复 ${res.report.touched} 条异常记录`);
              } catch (error) {
                toast.error("审计失败", error);
              } finally {
                setReconciling(false);
                setSaving(false);
              }
            }}
          >
            {reconciling ? "审计中…" : "审计并修复异常记录"}
          </button>
        </Row>
        <Row title="重新匹配" hint="改过文件夹名，或者 TMDB 新上了资料时用。手动选的海报不受影响。">
          <div className="flex flex-wrap gap-2">
            <SureButton label={`仅未匹配 ${stats.none} 个`} sure="确定重找" icon={<MagnifyingGlassIcon size={15} />} disabled={!stats.none}
              onRun={async () => { const r = await reset("none"); toast.success("会重新查找", `${r.cleared} 个名字`); }} />
            <SureButton label="全部重新匹配" sure="确定全部重来" icon={<ArrowsClockwiseIcon size={15} />}
              onRun={async () => { const r = await reset("auto"); toast.success("已清空自动匹配", `${r.cleared} 个，打开文件夹时重新匹配`); }} />
          </div>
        </Row>

        <Row title="图片缓存" hint="下载过的海报和剧照存在服务器上，之后不再请求 TMDB。清掉后会按需重新下载。">
          <SureButton label={`清空 ${formatBytes(stats.image_bytes)}`} sure="确定清空" icon={<BroomIcon size={15} />} disabled={!stats.images}
            onRun={async () => { const r = await reset("images"); toast.success("已清空图片缓存", `${r.cleared} 张`); }} />
        </Row>

        <Row title="STRM 媒体库导出" hint="零网盘请求导出 .strm 与 .nfo 目录树，供 Infuse、VidHub、Emby / Jellyfin 直接挂载。">
          <button type="button" className="btn btn-line h-9 px-3.5 text-[13px]" onClick={() => setStrmOpen(true)}>
            打开导出面板
          </button>
        </Row>
      </Panel>
      <LibraryStrmSheet open={strmOpen} onClose={() => setStrmOpen(false)} />
    </fieldset>
  );
}
