import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { publicSettings } from "../../api/auth";
import { applyTouchIcon } from "../../lib/brand";
import { useProfiles } from "../../stores/profiles";
import { settings } from "../../api/admin";
import { ArrowLeftIcon, CaretDownIcon } from "@phosphor-icons/react";
import { Link, useLocation } from "wouter";
import { Sheet } from "../../components/Sheet";
import { Directory, SettingSearch, settingsEntries } from "./Directory";
import type { SettingItem } from "../../lib/types";
import { useSession } from "../../stores/session";
import { toast } from "../../stores/toast";
import { Field } from "./Form";
import { ErrorState } from "../../components/ErrorState";
import { SessionSettings } from "../../components/Devices";

const PlaybackSettings = lazy(() => import("./PosterSettings").then((m) => ({ default: m.PlaybackSettings })));
const ResourceSettings = lazy(() => import("./ResourceSettings").then((m) => ({ default: m.ResourceSettings })));
const PosterSettings = lazy(() => import("./PosterSettings"));
const AdultSettings = lazy(() => import("./AdultSettings"));

const NAMES: Record<string, string> = {
  home_icon: "首页图标",
  share_icon: "分享图标",
  home_container: "首页容器",
  settings_layout: "设置布局",
  hide_storage_details: "隐藏存储详情",
  hide_storage_details_in_manage_page: "在管理页隐藏存储详情",
  ppeelist_admin_folder_password: "管理员访问加密目录时需要密码",
  show_disk_usage_in_plain_text: "以文字显示磁盘用量",
  external_previews: "外部预览",
  iframe_previews: "嵌入式预览",
  audio_cover: "默认音频封面",
  preview_download_by_default: "默认预览下载内容",
  preview_archives_by_default: "默认预览压缩包",
  share_preview_download_by_default: "分享页默认预览下载内容",
  share_preview_archives_by_default: "分享页默认预览压缩包",
  readme_autorender: "自动渲染 README",
  filter_readme_scripts: "过滤 README 脚本",
  non_efs_zip_encoding: "ZIP 文件名默认编码",
  package_download: "打包下载",
  ignore_direct_link_params: "忽略的直链参数",
  webauthn_login_enabled: "允许 WebAuthn 登录",
  share_preview: "分享预览",
  share_archive_preview: "分享压缩包预览",
  share_force_proxy: "分享强制代理",
  share_summary_content: "分享摘要模板",
  handle_hook_after_writing: "写入后执行钩子",
  handle_hook_rate_limit: "钩子频率限制",
  ignore_system_files: "忽略系统文件",
  auto_update_index: "自动更新索引",
  index_progress: "索引进度",
  sso_client_id: "客户端 ID",
  sso_client_secret: "客户端密钥",
  sso_login_enabled: "启用单点登录",
  sso_login_platform: "登录平台",
  sso_oidc_username_key: "OIDC 用户名字段",
  sso_organization_name: "组织名称",
  sso_application_name: "应用名称",
  sso_endpoint_name: "端点名称",
  sso_jwt_public_key: "JWT 公钥",
  sso_extra_scopes: "额外授权范围",
  sso_auto_register: "自动注册",
  sso_default_dir: "默认目录",
  sso_default_permission: "默认权限",
  sso_compatibility_mode: "兼容模式",
  sso_postmessage_origin: "消息来源域名",
  ldap_login_enabled: "启用 LDAP 登录",
  ldap_server: "LDAP 服务器",
  ldap_skip_tls_verify: "跳过 TLS 证书校验",
  ldap_manager_dn: "管理员 DN",
  ldap_manager_password: "管理员密码",
  ldap_user_search_base: "用户搜索基准",
  ldap_user_search_filter: "用户搜索过滤条件",
  ldap_default_permission: "默认权限",
  ldap_default_dir: "默认目录",
  ldap_login_tips: "登录提示",
  s3_buckets: "存储桶",
  s3_access_key_id: "访问密钥 ID",
  s3_secret_access_key: "访问密钥",
  ftp_public_host: "公网主机地址",
  ftp_pasv_port_map: "被动模式端口映射",
  ftp_mandatory_tls: "强制 TLS",
  ftp_implicit_tls: "隐式 TLS",
  ftp_tls_private_key_path: "TLS 私钥路径",
  ftp_tls_public_cert_path: "TLS 证书路径",
  sftp_disable_password_login: "禁用 SFTP 密码登录",
  offline_download_task_threads_num: "离线下载并发数",
  offline_download_transfer_task_threads_num: "离线转存并发数",
  upload_task_threads_num: "上传并发数",
  copy_task_threads_num: "复制并发数",
  move_task_threads_num: "移动并发数",
  decompress_download_task_threads_num: "解压下载并发数",
  decompress_upload_task_threads_num: "解压上传并发数",
  max_client_download_speed: "客户端下载限速",
  max_client_upload_speed: "客户端上传限速",
  max_server_download_speed: "服务端下载限速",
  max_server_upload_speed: "服务端上传限速",
  site_title: "站点标题",
  announcement: "公告",
  pagination_type: "分页方式",
  default_page_size: "默认分页大小",
  allow_indexed: "允许搜索引擎收录",
  allow_mounted: "显示挂载容量",
  robots_txt: "robots.txt",
  logo: "Logo",
  favicon: "Favicon",
  main_color: "主色",
  custom_head: "自定义 head",
  custom_body: "自定义 body",
  text_types: "文本类型",
  audio_types: "音频类型",
  video_types: "视频类型",
  image_types: "图片类型",
  proxy_types: "代理类型",
  proxy_ignore_headers: "代理忽略的请求头",
  audio_autoplay: "音频自动播放",
  video_autoplay: "视频自动播放",
  hide_files: "隐藏文件规则",
  customize_head: "自定义 head",
  customize_body: "自定义 body",
  link_expiration: "直链有效期（小时）",
  sign_all: "全部签名",
  privacy_regs: "隐私正则",
  ocr_api: "OCR 接口",
  filename_char_mapping: "文件名字符映射",
  forward_direct_link_params: "转发直链参数",
  search_index: "搜索索引",
  autoupdate_index: "自动更新索引",
  ignore_paths: "忽略路径",
  max_index_depth: "最大索引深度",
  multipart_enabled: "分片上传",
  multipart_chunk_size: "分片大小（MB）",
  version: "版本",
};

type Draft = Record<string, string>;
function Group({ group, draft, setDraft }: { group: number; draft: Draft; setDraft: (draft: Draft) => void }) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["settings", group], queryFn: () => settings.list([group]) });

  const mutationKey = ["save-settings", group];
  const mutation = useMutation({ mutationKey, mutationFn: (items: SettingItem[]) => settings.save(items), gcTime: 0, networkMode: "always" });
  const busy = useIsMutating({ mutationKey }) > 0;

  const items = useMemo(
    () => (query.data ?? []).filter((item) => item.flag !== 3).sort((a, b) => a.index - b.index),
    [query.data],
  );
  const [search, setSearch] = useState("");
  const term = items.length <= 8 ? "" : search.trim().toLowerCase();
  const visible = items.filter((item) => [item.key, NAMES[item.key]].join(" ").toLowerCase().includes(term));
  const changes = items.filter(
    (item) => item.flag !== 2 && Object.hasOwn(draft, item.key) && item.value !== draft[item.key],
  );
  const dirty = changes.length;
  const save = async (): Promise<void> => {
    if (busy) return;
    try {
      const changed: SettingItem[] = changes.map((item) => ({ ...item, value: draft[item.key] }));
      for (const item of changed) {
        if (item.type !== "number") continue;
        const n = Number(item.value);
        if (!/^-?\d+$/.test(item.value) || !Number.isSafeInteger(n) || (item.key === "default_page_size" && n < 1))
          throw new Error((NAMES[item.key] ?? item.key) + " 数值无效");
        if (/^max_(client|server)_(upload|download)_speed$/.test(item.key) && n === 0)
          throw new Error("限速不能为 0，请填写正整数或用 -1 表示不限速");
      }
      const me = useSession.getState().me;
      await mutation.mutateAsync(changed);
      if (useSession.getState().me !== me) return;
      client.setQueryData<SettingItem[]>(["settings", group], previous =>
        previous?.map(item => changed.find(entry => entry.key === item.key) ?? item));
      setDraft({});
      toast.success("已保存设置", `${changed.length} 项`);
      await client.invalidateQueries({ queryKey: ["settings", group] });
      if (changed.some(item => item.flag === 0)) {
        try {
          const latest = await publicSettings();
          if (useSession.getState().me === me) {
            useSession.setState({ settings: latest });
            if (latest.site_title) document.title = latest.site_title;
            void applyTouchIcon(latest);
          }
        } catch (error) { toast.error("已保存，刷新站点设置失败", error); }
      }
    } catch (error) {
      toast.error("保存失败", error);
      await client.invalidateQueries({ queryKey: ["settings", group] });
    }
  };
  if (query.isPending)
    return (
      <div className="space-y-3">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="skeleton h-16 rounded-xl" />
        ))}
      </div>
    );
  if (query.isError) return <ErrorState className="overflow-x-clip" error={query.error} onRetry={() => query.refetch()} />;
  return (
    <div>
      {items.length > 8 && (
        <div className="mb-4">
          <SettingSearch query={search} setQuery={setSearch} label="筛选当前设置" placeholder="筛选本页设置" />
        </div>
      )}
      <div className="manage-fields" inert={busy}>
        {visible.map((item) => (
          <div key={item.key}>
            <Field
              compact
              spec={{
                name: item.key,
                label: NAMES[item.key] ?? item.key.replaceAll("_", " "),
                type: item.type,
                options: item.options,
                help: item.help,
                readOnly: item.flag === 2,
              }}
              value={draft[item.key] ?? item.value}
              onChange={(value) => {
                const next = { ...draft };
                if (String(value) === item.value) delete next[item.key];
                else next[item.key] = String(value);
                setDraft(next);
              }}
            />
          </div>
        ))}
        {!visible.length && (
          <p role="status" className="py-6 text-muted">
            {items.length ? "没有匹配的设置" : "这个分组没有设置项。"}
          </p>
        )}
      </div>
      <AnimatePresence>
        {dirty > 0 && (
          <motion.div
            className="glass sticky bottom-6 mt-8 flex items-center justify-between gap-4 rounded-2xl px-4 py-3 hairline"
            style={{ boxShadow: "var(--shadow-float)" }}
            initial={{ opacity: 0, y: 30, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20 }}
            transition={{ duration: 0.16 }}
          >
            <span className="text-[13.5px]">{dirty} 项未保存</span>
            <div className="flex gap-2">
              <button className="btn btn-ghost" disabled={busy} onClick={() => setDraft({})}>
                还原
              </button>
              <button className="btn btn-primary" disabled={busy} onClick={() => void save()}>
                保存
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function Settings() {
  const [location] = useLocation();
  const entry = settingsEntries.find((e) => e.path === location.split("/")[3]);
  const [chooser, setChooser] = useState(false);
  // Account-scoped, in-memory only. Session changes clear the query client.
  const client = useQueryClient();
  const key = ["manage-drafts", useSession(s => s.me?.id), useProfiles(s => s.activeId)];
  type Drafts = Record<number, Draft>;
  const { data: drafts } = useQuery<Drafts>({ queryKey: key, initialData: {}, enabled: false, gcTime: 30 * 60_000 });
  const dirty = Object.values(drafts).some((d) => Object.keys(d).length > 0);
  useEffect(() => {
    setChooser(false);
  }, [location]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  if (!entry) return <Directory drafts={drafts} />;
  const { id, label } = entry;
  return (
    <>
      <div className="manage-setting-head mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link href="/@manage/settings" aria-label="返回全部设置" className="btn btn-line size-11 p-0">
            <ArrowLeftIcon size={20} />
          </Link>
          <h2 className="text-[23px] font-semibold tracking-tight">{label}</h2>
        </div>
        <button
          type="button"
          className="btn btn-ghost"
          aria-label="切换分类"
          aria-haspopup="dialog"
          aria-expanded={chooser}
          onClick={() => setChooser(true)}
        >
          <span className="max-[374px]:hidden">切换分类</span>
          <CaretDownIcon size={15} />
        </button>
      </div>
      <Sheet open={chooser} onClose={() => setChooser(false)} title="全部设置" width={540}>
        <Directory compact drafts={drafts} active={id} onChoose={() => setChooser(false)} />
      </Sheet>
      <Suspense fallback={<div className="skeleton h-32 rounded-2xl" role="status" aria-label="正在加载设置" />}>
        <div key={id} className="manage-settings">
          {id === 100 ? (
            <PosterSettings />
          ) : id === 102 ? (
            <AdultSettings />
          ) : id === 101 ? (
            <SessionSettings />
          ) : id === 103 ? (
            <PlaybackSettings />
          ) : id === 104 ? (
            <ResourceSettings />
          ) : (
            <Group
              group={id}
              draft={drafts[id] ?? {}}
              setDraft={(draft) => client.setQueryData<Drafts>(key, previous => {
                const next = { ...previous };
                if (Object.keys(draft).length) next[id] = draft;
                else if (previous?.[id] === drafts[id]) delete next[id];
                return next;
              })}
            />
          )}
        </div>
      </Suspense>
    </>
  );
}
