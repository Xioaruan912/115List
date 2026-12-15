import { apiBase } from "./config";
import type { ApiResponse } from "./types";

const TOKEN_KEY = "token"; // the same key the official front end uses

export class ApiError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
    this.name = "ApiError";
  }
}

let unauthorized: () => void = () => undefined;
let profileLocked: (scope: "owner" | "active") => void = () => undefined;
let profileHeaders: { id: string; token: string; ownerToken: string } = { id: "", token: "", ownerToken: "" };

export function onUnauthorized(handler: () => void): void {
  unauthorized = handler;
}

export function onProfileLocked(handler: (scope: "owner" | "active") => void): void {
  profileLocked = handler;
}

export function setProfileHeaders(next: { id?: string; token?: string; ownerToken?: string }): void {
  profileHeaders = {
    id: next.id ?? "",
    token: next.token ?? "",
    ownerToken: next.ownerToken ?? "",
  };
}

export function getProfileHeaders(): { id: string; token: string; ownerToken: string } {
  return { ...profileHeaders };
}

export function getToken(): string {
  try { return localStorage.getItem(TOKEN_KEY) ?? ""; } catch { return ""; }
}

export function setToken(token: string): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* private mode: the session still works until reload */ }
}

export function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = getToken();
  const headers: Record<string, string> = { "X-Profile-Client": "1" };
  if (token) headers.Authorization = token;
  if (profileHeaders.id) headers["X-Profile-Id"] = profileHeaders.id;
  if (profileHeaders.token) headers["X-Profile-Token"] = profileHeaders.token;
  if (profileHeaders.ownerToken) headers["X-Profile-Owner-Token"] = profileHeaders.ownerToken;
  return { ...headers, ...extra };
}

type Query = Record<string, string | number | boolean | undefined>;

function url(path: string, query?: Query): string {
  const out = `${apiBase}/api${path}`;
  if (!query) return out;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
  const text = params.toString();
  return text ? `${out}?${text}` : out;
}

async function parse<T>(response: Response, headers: Record<string, string>, path: string): Promise<T> {
  let body: ApiResponse<T>;
  try {
    body = await response.json() as ApiResponse<T>;
  } catch {
    throw new ApiError(response.status, `服务器返回 ${response.status}`);
  }
  if (body.code === 401) {
    if (getToken() === (headers.Authorization ?? "")) unauthorized();
    throw new ApiError(401, body.message || "请重新登录");
  }
  if (body.code === 423) {
    // A late response from a previous account/profile or pre-unlock request
    // must not invalidate the newly selected profile's proof.
    if (getToken() === (headers.Authorization ?? "") && profileHeaders.id === (headers["X-Profile-Id"] ?? "") &&
        profileHeaders.token === (headers["X-Profile-Token"] ?? "") && profileHeaders.ownerToken === (headers["X-Profile-Owner-Token"] ?? "")) {
      profileLocked(path.startsWith("/ppeelist/profiles/") && path !== "/ppeelist/profiles/unlock" ? "owner" : "active");
    }
    throw new ApiError(423, body.message || "需要验证观影档案口令");
  }
  if (body.code !== 200) throw new ApiError(body.code, body.message || `请求失败 (${body.code})`);
  return body.data;
}

export async function get<T>(path: string, query?: Query, signal?: AbortSignal): Promise<T> {
  const headers = authHeaders();
  return parse<T>(await fetch(url(path, query), { headers, signal }), headers, path);
}

export async function post<T>(path: string, body?: unknown, query?: Query, signal?: AbortSignal): Promise<T> {
  const headers = authHeaders({ "Content-Type": "application/json" });
  return parse<T>(await fetch(url(path, query), {
    method: "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  }), headers, path);
}

export { url as apiUrl };
