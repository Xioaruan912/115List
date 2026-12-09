import { ApiError } from "./api";
import { COPY_REQUIRED_NEXT_STEP, transferStatusLabels } from "./operationResults";

const CROSS_MOVE_REFUSED = "cross-storage or non-native move requires copy and verification; source retained";
const DESTINATION_CHECK_REFUSED = "destination conflicts could not be checked; no files were changed";
const COPY_INSIDE_SOURCE = "cannot copy to the same path or into a source folder";

export function isCrossMoveRefused(error: unknown): boolean {
  return error instanceof ApiError && error.code === 409 && error.message === CROSS_MOVE_REFUSED;
}

export function isDestinationCheckRefused(error: unknown): boolean {
  return error instanceof ApiError && error.code === 409 && error.message === DESTINATION_CHECK_REFUSED;
}

function isCopyInsideSource(error: unknown): boolean {
  return error instanceof ApiError && error.code === 400 && error.message === COPY_INSIDE_SOURCE;
}

/**
 * What a person reads when something fails. Server and driver messages are
 * English, long and full of paths ("failed to list archive [/a/b.iso]/: UDF
 * volumes are not supported"); none of that reaches the screen. Each failure
 * becomes a short reason and a next step; the raw text stays in the console
 * and behind a "复制详情" button.
 */
export interface Explained {
  title: string;
  hint: string;
  /** Whether trying again can help. */
  retry: boolean;
  raw: string;
}

type Rule = [RegExp, string, string, boolean];

// First match wins: the specific before the general.
const RULES: Rule[] = [
  [/档案口令必须为 4 位数字/, "口令需要 4 位数字", "请输入 4 位数字口令，例如 2580。", false],
  [/档案口令不正确/, "档案口令不对", "请重新输入 4 位数字口令。", true],
  [/口令错误次数过多/, "口令尝试次数过多", "请等待 1 分钟后再试。", true],
  [/需要主档案口令验证/, "需要主档案口令", "请先输入主档案口令解锁后再管理档案。", true],
  [/私密或加密保护目录不能分配给成员档案/, "该目录受隐私保护", "私密或加密目录不能分配给家庭成员档案。", false],
  [/根目录名称重复/, "目录末尾名称重复", "同一档案不能同时包含末尾文件夹名称相同的目录，请换一个或选上级目录。", false],
  [/密钥错误|security key/, "115 安全密钥不对", "清空回收站需要 115 的 6 位安全密钥。", false],
  [/simplehttp tool does not support/, "SimpleHttp 下不了磁力链接", "工具换成网盘自带的离线下载（比如 115 Cloud），或者 aria2 / qBittorrent。", false],
  [/ed2k protocol is not supported/, "这个工具下不了 ed2k 链接", "换成 115 或迅雷的离线下载。", false],
  [/udf volumes? are not supported/, "这个光盘镜像打不开", "它是 UDF 格式的 ISO，网页里还不能直接浏览。下载后用本地播放器打开就行。", false],
  [/wrong adult vault password/, "私密密码不对", "再输入一次试试。", true],
  [/adult vault is locked/, "私密片库已上锁", "输入独立访问密码解锁后再查看。", true],
  [/wrong archive password|archive password|bad password/, "压缩包密码不对", "再输入一次试试。", true],
  [/(not supported|unsupported|unknown format|not a valid|cannot open|invalid header|not an archive)/, "这个格式打不开", "网页里暂时看不了，下载到本地再打开。", false],
  [/share code|sharing code|访问码错误|提取码错误|提取码不对/, "提取码不对", "这条分享的访问码无效，换一条试试。", false],
  [/分享已取消|分享已失效|已过期|expired|no longer valid|invalid sharing/, "分享已失效", "这个 115 分享已被取消或过期，换一条资源试试。", false],
  [/sharing not found|share does not exist|分享不存在|nothing there/, "分享不存在或已清空", "这个 115 分享已经没有文件了，换一条资源试试。", false],
  [/违规|已被屏蔽|禁止分享/, "分享已被限制", "115 限制了这个分享链接，换一条资源试试。", false],
  [/password is incorrect|need password|password/, "需要密码", "这个文件夹设了密码。", true],
  [/permission|forbidden|not allowed|access denied/, "没有权限", "这个操作需要管理员给你开通权限。", false],
  [/guest user is disabled/, "本站未开放访客浏览", "请使用你的账号登录。", false],
  [/token|unauthorized|login/, "登录已过期", "重新登录一下就好。", false],
  [/tmdb is not configured/, "还没设置 TMDB", "管理员在 设置 › 影视库 里填上 TMDB 令牌后就能用。", false],
  [/outside the media library paths/, "这里不在影视库里", "管理员在 设置 › 影视库 的生效目录里加上这个文件夹后就能用。", false],
  [/mount path already used/, "这个挂载路径已经有存储了", "换一个路径，比如在后面加上文件夹名。", false],
  [/no such 115 storage|this storage is not working/, "这个 115 账号现在用不了", "先在存储列表里确认它是「工作中」，再回来选文件夹。", true],
  [/choose a folder and a mount path/, "还没选好", "选一个文件夹，再填挂载路径。", false],
  [/^file copy stopped: destination already exists; overwrite not permitted$/, "目标已有同名文件，未覆盖", "先核对目标目录。若确实要替换，请重新发起复制并明确选择覆盖。", false],
  [/^file copy stopped: destination could not be verified$/, "未能核对目标，复制已停止", "确认目标目录恢复可访问后，再重试任务。", true],
  [/cannot complete directory copy: this local storage excludes hidden entries$/, "目录含当前存储隐藏的内容，未能完整复制", "请先核对目标已有内容。只需可见内容时，可单独选择文件复制。", false],
  [/already exists?|file exists|\] exists|same name/, "已经有同名的文件", "换个名字，或者先处理掉同名的那个。", false],
  [/storage not found|failed get storage|storage is not|not mounted|storage.*disabled/, "这里的存储还没准备好", "稍后再试，或者请管理员检查一下存储。", true],
  [/object not found|not found|no such file|does not exist|not exist|404/, "找不到这个文件", "它可能被移动、改名或删除了，刷新一下看看。", true],
  [/\b405\b|waf|too many|rate limit|\b429\b|频繁/, "网盘有点忙", "请求太频繁，网盘暂时限流了。过一两分钟再试。", true],
  [/quota|no space|insufficient|capacity|空间不足/, "空间不够了", "清理一些文件后再试。", false],
  [/site asks for a human check/, "资源站开启了人机验证", "服务器无法直接读取，可以改用内置直搜或在浏览器中打开搜索。", false],
  [/site unreachable|site answered http/, "资源站暂时打不开", "换个搜索源，或稍后再试。", true],
  [/no magnet on the page/, "页面里没有找到磁力链接", "换一条资源试试。", false],
  [/射手网|assrt|subtitle/, "射手网这边没有取到", "换一个字幕包，或过一会儿再试。", true],
  [/timeout|timed out|deadline|tls|\beof\b|connection (reset|refused|closed)|no such host|i\/o|broken pipe|bad gateway|502|503|504/, "网盘连接不稳定", "这次没连上网盘，重试一般就好。", true],
  [/failed to fetch|networkerror|load failed|network/, "网络断开了", "检查一下网络再重试。", true],
];

export function rawMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try { return JSON.stringify(error); } catch { return String(error); }
}

export function explain(error: unknown): Explained {
  const raw = rawMessage(error);
  const text = raw.toLowerCase();
  // 115's own words for a refused offline link are already Chinese and say exactly what is wrong.
  const refused = /115 offline download: (.+?) \(code (-?\d+)\)/.exec(raw);
  if (refused) return { title: `115 没接受：${refused[1]}`, hint: "换一个链接，或在 115 的云下载里直接添加看看。", retry: false, raw };
  if (/not in 115's offline list/.test(text)) return { title: "115 的云下载里找不到这个任务", hint: "可能被 115 拒绝了，或在 115 里被删掉了。", retry: true, raw };
  if (isCrossMoveRefused(error)) return { title: transferStatusLabels.copy_required, hint: COPY_REQUIRED_NEXT_STEP, retry: false, raw };
  if (isDestinationCheckRefused(error)) return { title: "未能核对目标的同名项目，没有修改文件", hint: "请先核对目标目录能否访问，再决定是否重新提交。", retry: false, raw };
  if (isCopyInsideSource(error)) return { title: "没有执行复制", hint: "不能复制到原位置，也不能把文件夹复制到它自身或其子文件夹。请选择其他目标目录。", retry: false, raw };
  for (const [pattern, title, hint, retry] of RULES) {
    if (pattern.test(text)) return { title, hint, retry, raw };
  }
  const shareErr = /115 share: (.+)/.exec(raw);
  if (shareErr) return { title: `115 秒存失败：${shareErr[1].trim()}`, hint: "这条分享可能已失效或受限，换一条试试。", retry: false, raw };
  if (error instanceof ApiError) {
    if (error.code === 401) return { title: "登录已过期", hint: "重新登录一下就好。", retry: false, raw };
    if (error.code === 403) return { title: "没有权限", hint: "这个操作需要管理员给你开通权限。", retry: false, raw };
    if (error.code === 404) return { title: "找不到这个文件", hint: "它可能被移动、改名或删除了。", retry: true, raw };
    if (error.code === 423) return { title: "需要验证档案口令", hint: "请选择观影档案或输入 4 位数字口令。", retry: true, raw };
    if (error.code === 429) return { title: "操作太频繁", hint: "歇一会儿再试。", retry: true, raw };
  }
  return { title: "这次没有成功", hint: "可能是网盘一时没有响应，稍后再试一次。", retry: true, raw };
}

/** For places with room for one line only. */
export function reason(error: unknown): string {
  const { raw, title, hint } = explain(error);
  if (raw) console.warn("[tgvio-web]", raw);
  // Legacy clients receive an error instead of a receipt. Keep the safe
  // alternative visible where the UI only renders this compact reason.
  return isCrossMoveRefused(error) || isDestinationCheckRefused(error) || isCopyInsideSource(error) ? `${title}。${hint}` : title;
}
