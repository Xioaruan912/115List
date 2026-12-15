import { get, post } from "../lib/api";

export type ProfileColor = "lime" | "sky" | "amber" | "rose" | "teal" | "slate";
export type ProfileIcon = "user" | "smile" | "star" | "heart" | "film" | "sparkle";

export interface FamilyProfile {
  id: string;
  name: string;
  color: ProfileColor;
  icon: ProfileIcon;
  kids?: boolean;
  only_kids_cat?: boolean;
  can_write?: boolean;
  paths?: string[];
  has_pin?: boolean;
  scope_unavailable?: boolean;
  created_at: number;
}

export interface ProfilesSnapshot {
  owner_name: string;
  owner_color: ProfileColor;
  owner_has_pin: boolean;
  owner_unlocked: boolean;
  active_unlocked?: boolean;
  prompt_on_open: boolean;
  items: FamilyProfile[];
  owner_token?: string;
  saved_id?: string;
}

export interface SaveProfileReq {
  id?: string;
  name: string;
  color: ProfileColor;
  icon: ProfileIcon;
  kids: boolean;
  only_kids_cat: boolean;
  can_write: boolean;
  paths?: string[];
  new_pin?: string;
  clear_pin?: boolean;
}

export interface SaveOwnerReq {
  owner_name: string;
  owner_color: ProfileColor;
  prompt_on_open: boolean;
  new_pin?: string;
  clear_pin?: boolean;
}

export interface DirEntry {
  name: string;
  modified: string;
}

export const profilesApi = {
  list: () => get<ProfilesSnapshot>("/ppeelist/profiles"),
  unlock: (profile_id: string, pin: string) =>
    post<{ token: string }>("/ppeelist/profiles/unlock", { profile_id, pin }),
  saveOwner: (req: SaveOwnerReq) =>
    post<ProfilesSnapshot>("/ppeelist/profiles/owner", req),
  saveProfile: (req: SaveProfileReq) =>
    post<ProfilesSnapshot>("/ppeelist/profiles/save", req),
  deleteProfile: (id: string) =>
    post<ProfilesSnapshot>("/ppeelist/profiles/delete", { id }),
  dirs: (path: string) =>
    post<DirEntry[]>("/ppeelist/profiles/dirs", { path }),
};
