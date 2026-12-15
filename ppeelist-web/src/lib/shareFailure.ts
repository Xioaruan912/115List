import { ApiError } from "./api";

export interface ShareFailure {
  kind: "wrong-code" | "need-code" | "ambiguous-code" | "missing" | "expired" | "spent" | "denied" | "temporary" | "unknown";
  title: string;
  hint: string;
  retry?: boolean;
}

export function classifyShareFailure(error: unknown): ShareFailure {
  const message = (error instanceof Error ? error.message : "").trim().toLowerCase().replace(/[.!。]$/, "");
  const code = error instanceof ApiError ? error.code : undefined;
  if (code === 403) {
    if (/^(wrong share code|invalid share code|password is incorrect|提取码不对|提取码错误)$/.test(message)) {
      return { kind: "wrong-code", title: "提取码不对，再试一次", hint: "请核对发送人给你的提取码。" };
    }
    if (/^(share code is required|share password is required|需要提取码)$/.test(message)) {
      return { kind: "need-code", title: "需要提取码", hint: "请输入分享人给你的提取码。" };
    }
    // Some older servers intentionally did not distinguish access rules
    // from a password mismatch. Offer a code without claiming it was wrong.
    if (message === "password is incorrect or you have no permission") {
      return { kind: "ambiguous-code", title: "暂时无法访问这个分享", hint: "请核对提取码，或向分享人确认你有访问权限。" };
    }
  }
  // Older servers use a 500 envelope for these known terminal reasons.
  if (/^(the share (does not exist|was not found)|sharing not found)$/.test(message)) {
    return { kind: "missing", title: "这个分享不存在", hint: "可能已被删除，请向分享人索取新链接。" };
  }
  if (/^(the share visit limit has been reached|share visit limit reached)$/.test(message)) {
    return { kind: "spent", title: "分享次数已用完", hint: "请向分享人索取新链接。" };
  }
  if (/^(the share has expired( or is no longer valid)?|the share is disabled|invalid sharing)$/.test(message) || code === 410) {
    return { kind: "expired", title: "链接已失效", hint: "分享可能已过期、被停用或次数已用完，请联系分享人。" };
  }
  if (code === 401 || code === 403 || code === 423) {
    return { kind: "denied", title: "没有权限访问这个分享", hint: "请向分享人确认访问权限，或请对方重新分享。" };
  }
  if (code === 404) return { kind: "missing", title: "找不到这个分享内容", hint: "请检查链接是否完整，或向分享人索取新链接。" };
  if ((code !== undefined && (code === 0 || code >= 500 || code === 408 || code === 429)) ||
    (code === undefined && (error instanceof TypeError || /failed to fetch|network|offline|load failed|timeout/.test(message)))) {
    return { kind: "temporary", title: "暂时打不开这个分享", hint: "网络或服务器暂时没响应，可以在这里重试。", retry: true };
  }
  return { kind: "unknown", title: "这次没能打开分享", hint: "请检查链接，或请分享人确认链接是否可用。", retry: true };
}

export function asksShareCode(failure: ShareFailure | null): boolean {
  return failure?.kind === "wrong-code" || failure?.kind === "need-code" || failure?.kind === "ambiguous-code";
}
