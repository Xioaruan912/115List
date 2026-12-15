import { get, post } from "../lib/api";

export interface NotifyStatus {
  enabled: boolean;
  auto_subtitle: boolean;
  bark_set: boolean;
  bark_hint?: string;
  telegram_set: boolean;
  telegram_token_hint?: string;
  telegram_chat_id?: string;
  webhook_set: boolean;
  webhook_hint?: string;
  on_organize: boolean;
  on_wishlist: boolean;
  on_cookie_alert: boolean;
}

export interface NotifyPatch {
  enabled?: boolean;
  auto_subtitle?: boolean;
  bark_url?: string;
  telegram_bot_token?: string;
  telegram_chat_id?: string;
  webhook_url?: string;
  on_organize?: boolean;
  on_wishlist?: boolean;
  on_cookie_alert?: boolean;
}

export const notifyAdmin = {
  get: () => get<NotifyStatus>("/admin/ppeelist/notify"),
  save: (patch: NotifyPatch) => post<NotifyStatus>("/admin/ppeelist/notify", patch),
  test: () => post<{ ok: boolean }>("/admin/ppeelist/notify/test"),
};
