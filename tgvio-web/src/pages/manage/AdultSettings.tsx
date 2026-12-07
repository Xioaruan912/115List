import {
  BroomIcon, FolderPlusIcon, FolderSimpleIcon, KeyIcon, LockKeyIcon, XIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { adultAdmin, type AdultAdminConfig } from "../../api/adult";
import { shortsAdmin } from "../../api/shorts";
import { FolderPicker } from "../../components/Dialogs";
import { ErrorState } from "../../components/ErrorState";
import { NumberRoll } from "../../components/NumberRoll";
import { Sheet } from "../../components/Sheet";
import { toast } from "../../stores/toast";

function Row({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 py-5 sm:flex-row sm:items-center sm:justify-between sm:gap-8">
      <div className="min-w-0">
        <p className="text-[14px] font-medium">{title}</p>
        {hint && <p className="mt-0.5 max-w-[54ch] text-[12.5px] leading-relaxed text-muted">{hint}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export default function AdultSettings() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["adult-admin"],
    queryFn: adultAdmin.get,
    refetchInterval: q => (q.state.data && q.state.data.stats.total > q.state.data.stats.scraped && q.state.data.config.auto_scrape ? 5000 : false),
  });
  const shortsQuery = useQuery({
    queryKey: ["shorts-admin"],
    queryFn: shortsAdmin.get,
  });
  const [picking, setPicking] = useState<null | "long" | "shorts">(null);
  const [target, setTarget] = useState("/");
  const [pwdOpen, setPwdOpen] = useState(false);
  const [pwdDraft, setPwdDraft] = useState("");
  const [mtUrl, setMtUrl] = useState<string | null>(null);
  const [mtToken, setMtToken] = useState("");
  const [proxyDraft, setProxyDraft] = useState<string | null>(null);
  const [jdbUser, setJdbUser] = useState("");
  const [jdbPass, setJdbPass] = useState("");
  const [jdbBusy, setJdbBusy] = useState(false);
  const [probingHost, setProbingHost] = useState(false);
  const [showContinue, setShowContinue] = useState(() => {
    try { return localStorage.getItem("tgvio-web:adult-continue-watching") === "1"; } catch { return false; }
  });

  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  if (!query.data) return <div className="skeleton h-48 rounded-[var(--radius-sheet)]" />;

  const { config, stats } = query.data;
  const paths = config.paths ?? [];
  const save = async (patch: Parameters<typeof adultAdmin.save>[0], msg: string): Promise<boolean> => {
    try {
      const next = await adultAdmin.save(patch);
      client.setQueryData(["adult-admin"], next);
      void client.invalidateQueries({ queryKey: ["adult-status"] });
      toast.success(msg);
      return true;
    } catch (error) {
      toast.error("没有保存", error);
      return false;
    }
  };

  const shortsPaths = shortsQuery.data?.config.paths ?? [];

  const addPath = async (): Promise<void> => {
    const clean = target.trim();
    if (!clean) return;
    if (picking === "shorts") {
      if (shortsPaths.includes(clean)) { toast.info("这个短视频目录已经在列表里了"); setPicking(null); return; }
      try {
        await shortsAdmin.save([...shortsPaths, clean]);
        void client.invalidateQueries({ queryKey: ["shorts-admin"] });
        void client.invalidateQueries({ queryKey: ["shorts-list"] });
        toast.success("已添加短视频目录并开始限速扫描", clean);
        setPicking(null);
      } catch (e) { toast.error("保存失败", e); }
      return;
    }
    if (paths.includes(clean)) { setPicking(null); return; }
    if (await save({ paths: [...paths, clean] }, "已添加私密片库目录")) setPicking(null);
  };

  const removePath = (p: string): void => {
    void save({ paths: paths.filter(x => x !== p) }, "已移除目录");
  };

  const removeShortsPath = async (p: string): Promise<void> => {
    try {
      await shortsAdmin.save(shortsPaths.filter(x => x !== p));
      void client.invalidateQueries({ queryKey: ["shorts-admin"] });
      void client.invalidateQueries({ queryKey: ["shorts-list"] });
      toast.success("已移除短视频目录", p);
    } catch (e) { toast.error("移除失败", e); }
  };

  return (
    <div>
      {/* Header & master switch */}
      <div className="flex items-start gap-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-surface text-accent-text hairline">
          <LockKeyIcon size={20} weight="fill" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[16px] font-semibold">扩展媒体库</h2>
          <p className="mt-0.5 max-w-[60ch] text-[12.5px] leading-relaxed text-muted">
            与普通影视库完全隔离的独立媒体空间：独立目录、自动番号刮削、访问口令与进度隔离，不会出现在普通片库、继续观看、全局搜索或外链分享中。
          </p>
        </div>
        <button type="button" role="switch" aria-checked={config.enabled} aria-label="启用私密片库" className="switch mt-1 shrink-0"
          onClick={() => void save({ enabled: !config.enabled }, config.enabled ? "已关闭私密片库" : "已开启私密片库")} />
      </div>

      {/* Stats */}
      <div className="mt-6 grid grid-cols-3 gap-3">
        <div className="rounded-[var(--radius-tile)] bg-accent-soft px-4 py-3.5">
          <p className="text-[12px] text-muted">已收录影片</p>
          <p className="mt-1 text-[22px] font-semibold tabular"><NumberRoll value={stats.total} /></p>
        </div>
        <div className="rounded-[var(--radius-tile)] bg-surface px-4 py-3.5 hairline">
          <p className="text-[12px] text-muted">已自动刮削</p>
          <p className="mt-1 text-[22px] font-semibold tabular"><NumberRoll value={stats.scraped} /></p>
        </div>
        <div className="rounded-[var(--radius-tile)] bg-surface px-4 py-3.5 hairline">
          <p className="text-[12px] text-muted">已索引演员</p>
          <p className="mt-1 text-[22px] font-semibold tabular"><NumberRoll value={stats.actors} /></p>
        </div>
      </div>

      <div className="mt-4 divide-y divide-line">
        {/* Paths */}
        <Row title="独立生效目录（长视频）" hint="只扫描和展示这些路径下的长视频，普通影视库和 TMDB 会自动跳过这些目录。添加目录后会在后台全自动扫描并刮削。">
          <button className="btn btn-line h-9 px-3.5 text-[13px]" onClick={() => { setTarget("/"); setPicking("long"); }}>
            <FolderPlusIcon size={15} />添加目录
          </button>
        </Row>
        {paths.length > 0 && (
          <div className="flex flex-wrap gap-2 py-3">
            {paths.map(p => (
              <span key={p} className="inline-flex items-center gap-1.5 rounded-[10px] bg-surface px-3 py-1.5 text-[13px] hairline">
                <FolderSimpleIcon size={15} weight="duotone" className="text-accent-text" />
                <span className="font-mono text-[12.5px]">{p}</span>
                <button className="ml-1 text-faint hover:text-danger" aria-label={`移除 ${p}`} onClick={() => removePath(p)}>
                  <XIcon size={13} />
                </button>
              </span>
            ))}
          </div>
        )}

        {/* Shorts roots */}
        <Row title="短视频生效目录" hint="供私密片库「短视频」分区限速索引（自动解析 TGVIO manifest.json 与合集，默认 /115/Yello/短视频）。">
          <button className="btn btn-line h-9 px-3.5 text-[13px]" onClick={() => { setTarget("/"); setPicking("shorts"); }}>
            <FolderPlusIcon size={15} />添加目录
          </button>
        </Row>
        {shortsPaths.length > 0 && (
          <div className="flex flex-wrap gap-2 py-3">
            {shortsPaths.map(p => (
              <span key={p} className="inline-flex items-center gap-1.5 rounded-[10px] bg-surface px-3 py-1.5 text-[13px] hairline">
                <FolderSimpleIcon size={15} weight="duotone" className="text-accent-text" />
                <span className="font-mono text-[12.5px]">{p}</span>
                <button className="ml-1 text-faint hover:text-danger" aria-label={`移除 ${p}`} onClick={() => void removeShortsPath(p)}>
                  <XIcon size={13} />
                </button>
              </span>
            ))}
          </div>
        )}

        {/* Independent Vault Password */}
        <Row title="独立访问密码" hint={config.password_enabled
          ? "已开启密码保护。每次关闭或离开私密片库，重新打开时都需要输入密码。"
          : config.password_set
            ? "已暂停密码保护（已保存的密码仍保留，随时可重新开启）。"
            : "开启后，每次离开或关闭私密片库再重新打开都需要输入独立密码。"}>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" role="switch" aria-checked={config.password_enabled} aria-label="开启私密片库密码" className="switch"
              onClick={() => {
                if (config.password_enabled) {
                  void save({ password_enabled: false }, "已关闭私密片库密码");
                } else if (config.password_set) {
                  void save({ password_enabled: true }, "已开启私密片库密码");
                } else {
                  setPwdDraft("");
                  setPwdOpen(true);
                }
              }} />
            <button type="button" className="btn btn-line h-9 px-3.5 text-[13px]" onClick={() => { setPwdDraft(""); setPwdOpen(o => !o); }}>
              <KeyIcon size={15} />{config.password_set ? "更改密码" : "设置密码"}
            </button>
            {config.password_set && (
              <button type="button" className="btn btn-ghost h-9 px-3 text-[13px] text-danger"
                onClick={() => void save({ new_password: "" }, "已清除独立密码")}>清除</button>
            )}
          </div>
        </Row>
        {pwdOpen && (
          <form className="flex gap-2 py-3" onSubmit={async e => {
            e.preventDefault();
            if (!pwdDraft.trim()) return;
            if (await save({ new_password: pwdDraft.trim() }, "已保存并开启独立访问密码")) {
              setPwdDraft("");
              setPwdOpen(false);
            }
          }}>
            <input className="field h-10 text-[14px]" type="password" value={pwdDraft} onChange={e => setPwdDraft(e.target.value)}
              placeholder="输入新的独立访问密码" autoFocus />
            <button type="submit" className="btn btn-primary h-10 shrink-0 px-4" disabled={!pwdDraft.trim()}>保存并开启</button>
          </form>
        )}

        {/* Continue Watching toggle (default OFF) */}
        <Row title="显示继续观看" hint="在私密片库顶部显示紧凑版继续观看条（默认关闭，也可在私密片库顶栏随时开关与清空）。">
          <button type="button" role="switch"
            aria-checked={showContinue}
            aria-label="显示继续观看" className="switch"
            onClick={() => {
              const next = !showContinue;
              setShowContinue(next);
              try { localStorage.setItem("tgvio-web:adult-continue-watching", next ? "1" : "0"); } catch { /* ignore */ }
              toast.info(next ? "已显示继续观看" : "已隐藏继续观看");
            }} />
        </Row>

        {/* Stealth mode */}
        <Row title="隐身入口模式" hint={<>默认开启：隐藏顶栏、手机底栏与搜索面板中的显式入口。日常可通过【长按「影院 / 片库」图标 5 秒】、【长按 5 秒或连点 3 次「片库」标题 / 左上角图标】或在搜索框输入 <span className="font-mono">//</span> 回车直接进入（直达路径 <span className="font-mono">/@space</span>）。</>}>
          <button type="button" role="switch" aria-checked={config.hide_nav} aria-label="隐身入口模式" className="switch"
            onClick={() => void save({ hide_nav: !config.hide_nav }, config.hide_nav ? "已显示顶栏扩展入口" : "已启用无痕隐身入口")} />
        </Row>

        {/* Aspect ratio */}
        <Row title="默认卡片比例" hint="横版 16:10 适合完整封面，竖版 2:3 适合竖版海报。">
          <div className="flex gap-1.5">
            {([["landscape", "横版 16:10"], ["portrait", "竖版 2:3"]] as [AdultAdminConfig["aspect"], string][]).map(([val, label]) => (
              <button key={val} type="button" onClick={() => void save({ aspect: val }, `已切换为${label}`)}
                className={`rounded-[10px] px-3 py-1.5 text-[13px] transition-colors ${config.aspect === val ? "bg-accent text-accent-ink font-medium" : "text-muted hairline hover:text-ink"}`}>
                {label}
              </button>
            ))}
          </div>
        </Row>

        {/* Auto scrape */}
        <Row title="自动番号刮削" hint="类似 TMDB，扫描或新增文件时后台限速自动按番号拉取标题、演员、片商与封面并缓存到本地。">
          <button type="button" role="switch" aria-checked={config.auto_scrape} aria-label="自动番号刮削" className="switch"
            onClick={() => void save({ auto_scrape: !config.auto_scrape }, config.auto_scrape ? "已关闭自动刮削" : "已开启自动刮削")} />
        </Row>

        {/* Auto rename */}
        <Row title="自动整理与命名" hint="有新增或刮削完成后，自动清理广告垃圾文件并将主视频与目录标准化命名为「[演员] 番号 [标签]」。">
          <button type="button" role="switch" aria-checked={config.auto_rename} aria-label="自动整理与命名" className="switch"
            onClick={() => void save({ auto_rename: !config.auto_rename }, config.auto_rename ? "已关闭自动整理命名" : "已开启自动整理命名")} />
        </Row>

        {/* Optional JavDB Host Selector & Account Pool */}
        <div className="py-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-[14px] font-medium">JavDB 镜像选线与账号池（可选增强）</p>
              <p className="mt-0.5 text-[12.5px] leading-relaxed text-muted">
                当前节点：<span className="font-mono">{config.javdb_host || "https://jdforrepam.com（默认镜像）"}</span>；添加免费账号后可解锁纯 JSON 磁力、官方预告片与 TOP250 榜单。
              </p>
            </div>
            <button type="button" className="btn btn-line h-8 shrink-0 px-3 text-[12.5px]" disabled={probingHost}
              onClick={() => {
                setProbingHost(true);
                void adultAdmin.javdbProbeHost()
                  .then(r => {
                    void client.invalidateQueries({ queryKey: ["adult-admin"] });
                    toast.success("已切换最快 JavDB 节点", `${r.host} · ${r.latency_ms} ms`);
                  })
                  .catch(e => toast.error("节点测速失败", e))
                  .finally(() => setProbingHost(false));
              }}>
              {probingHost ? "测速中…" : "自动测速选线"}
            </button>
          </div>
          {(config.javdb_accounts ?? []).length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {(config.javdb_accounts ?? []).map(a => (
                <span key={a.username} className="inline-flex items-center gap-2 rounded-[10px] bg-surface px-3 py-1.5 text-[12.5px] hairline">
                  <span className="font-medium text-ink">{a.username}</span>
                  {a.auto_relogin && <span className="rounded bg-accent-soft px-1.5 py-px text-[10.5px] text-accent-text">自动续期</span>}
                  <button type="button" className="text-faint hover:text-danger" aria-label={`移除 ${a.username}`}
                    onClick={() => void adultAdmin.javdbRemove(a.username).then(() => {
                      void client.invalidateQueries({ queryKey: ["adult-admin"] });
                      void client.invalidateQueries({ queryKey: ["adult-status"] });
                      toast.info("已移除 JavDB 账号", a.username);
                    })}>
                    <XIcon size={13} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <form className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto]" onSubmit={e => {
            e.preventDefault();
            if (!jdbUser.trim() || !jdbPass || jdbBusy) return;
            setJdbBusy(true);
            void adultAdmin.javdbLogin(jdbUser.trim(), jdbPass, true)
              .then(() => {
                setJdbUser("");
                setJdbPass("");
                void client.invalidateQueries({ queryKey: ["adult-admin"] });
                void client.invalidateQueries({ queryKey: ["adult-status"] });
                toast.success("JavDB 账号已登录并加入轮询池");
              })
              .catch(err => toast.error("JavDB 登录失败", err))
              .finally(() => setJdbBusy(false));
          }}>
            <input className="field h-9 text-[12.5px]" value={jdbUser} onChange={e => setJdbUser(e.target.value)}
              placeholder="JavDB 用户名或邮箱" autoComplete="off" />
            <input className="field h-9 text-[12.5px]" type="password" value={jdbPass} onChange={e => setJdbPass(e.target.value)}
              placeholder="密码（仅用于令牌过期自动续期）" autoComplete="new-password" />
            <button type="submit" className="btn btn-line h-9 px-3 text-[13px]" disabled={!jdbUser.trim() || !jdbPass || jdbBusy}>
              {jdbBusy ? "登录中…" : "添加账号"}
            </button>
          </form>
        </div>

        {/* Optional Scrape Proxy for MGS */}
        <div className="py-5">
          <p className="text-[14px] font-medium">可选刮削代理（补全 MGS 素人番号）</p>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-muted">SIRO / 374IMGN / 420HOI 等 MGS 番号在非日本 IP 会被 403 拦截；填入日本 HTTP/SOCKS5 代理即可补齐官方封面与演员。</p>
          <div className="mt-3 flex gap-2">
            <input className="field h-9 font-mono text-[12.5px]" value={proxyDraft ?? config.scrape_proxy ?? ""}
              onChange={e => setProxyDraft(e.target.value)} placeholder="http://127.0.0.1:7890 或 socks5://..." />
            <button type="button" className="btn btn-line h-9 shrink-0 px-3 text-[13px]"
              onClick={() => void save({ scrape_proxy: (proxyDraft ?? config.scrape_proxy ?? "").trim() }, "已保存刮削代理").then(ok => { if (ok) setProxyDraft(null); })}>
              保存
            </button>
          </div>
        </div>

        {/* Optional MetaTube */}
        <div className="py-5">
          <p className="text-[14px] font-medium">可选外部 MetaTube 接口</p>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-muted">留空则直接使用内置自动刮削器；如果你自建了 MetaTube 服务，可填在这里优先使用。</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <input className="field h-9 font-mono text-[12.5px]" value={mtUrl ?? config.metatube_url}
              onChange={e => setMtUrl(e.target.value)} placeholder="http://127.0.0.1:8080" />
            <div className="flex gap-2">
              <input className="field h-9 font-mono text-[12.5px]" type="password" value={mtToken}
                onChange={e => setMtToken(e.target.value)} placeholder={config.metatube_token ? "已设置令牌（留空不变）" : "令牌（可选）"} />
              <button type="button" className="btn btn-line h-9 shrink-0 px-3 text-[13px]"
                onClick={() => void save({ metatube_url: mtUrl ?? config.metatube_url, ...(mtToken ? { metatube_token: mtToken } : {}) }, "已保存 MetaTube 配置").then(ok => { if (ok) { setMtUrl(null); setMtToken(""); } })}>
                保存
              </button>
            </div>
          </div>
        </div>

        {/* Reset cache */}
        <Row title="清空私密刮削缓存" hint="清空本地私密元数据和封面缓存，不影响网盘里的任何真实视频文件。">
          <button className="btn btn-line h-9 px-3.5 text-[13px] text-danger" onClick={async () => {
            try {
              const r = await adultAdmin.reset();
              void client.invalidateQueries({ queryKey: ["adult-admin"] });
              void client.invalidateQueries({ queryKey: ["adult-library"] });
              toast.success("已清空私密缓存", `共清除 ${r.cleared} 条记录`);
            } catch (e) { toast.error("清空失败", e); }
          }}>
            <BroomIcon size={15} />清空缓存
          </button>
        </Row>
      </div>

      <Sheet open={picking !== null} onClose={() => setPicking(null)} width={520} title={picking === "shorts" ? "选择短视频目录" : "选择私密片库目录"}
        footer={<><button className="btn btn-ghost" onClick={() => setPicking(null)}>取消</button>
          <button className="btn btn-primary" onClick={() => void addPath()}>添加这个目录</button></>}>
        <FolderPicker start="/" value={target} onChange={setTarget} />
        <p className="mt-2 font-mono text-[12px] text-faint">{target}</p>
      </Sheet>
    </div>
  );
}
