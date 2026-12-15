import { create } from "zustand";
import { clearAdultSession } from "../api/adult";
import * as auth from "../api/auth";
import {
  profilesApi,
  type FamilyProfile,
  type ProfileColor,
  type ProfilesSnapshot,
  type SaveOwnerReq,
  type SaveProfileReq,
} from "../api/profiles";
import { forgetPasswords } from "../hooks/useDir";
import { onProfileLocked, setProfileHeaders } from "../lib/api";
import { discardPendingProgress, flushProgress, syncProgress } from "../lib/progress";
import { migrateLegacyWebStorage } from "../lib/storageCompat";
import { queryClient } from "../lib/query";
import { scopePins } from "./pins";
import { useSession } from "./session";

migrateLegacyWebStorage();

const ACTIVE_PREFIX = "ppeelist:profile:";
const TOKEN_PREFIX = "ppeelist:ptok:";
const PROMPTED_PREFIX = "ppeelist:pprompt:";

function readStoredActive(userId: number): string {
  try {
    return localStorage.getItem(`${ACTIVE_PREFIX}${userId}`) ?? "";
  } catch {
    return "";
  }
}

function writeStoredActive(userId: number, profileId: string): void {
  try {
    if (profileId) localStorage.setItem(`${ACTIVE_PREFIX}${userId}`, profileId);
    else localStorage.removeItem(`${ACTIVE_PREFIX}${userId}`);
  } catch { /* ignore */ }
}

function readToken(userId: number, profileId: string): string {
  try {
    return sessionStorage.getItem(`${TOKEN_PREFIX}${userId}:${profileId || "owner"}`) ?? "";
  } catch {
    return "";
  }
}

function writeToken(userId: number, profileId: string, token: string): void {
  try {
    const k = `${TOKEN_PREFIX}${userId}:${profileId || "owner"}`;
    if (token) sessionStorage.setItem(k, token);
    else sessionStorage.removeItem(k);
  } catch { /* ignore */ }
}

function hasPromptedThisTab(userId: number): boolean {
  try {
    return sessionStorage.getItem(`${PROMPTED_PREFIX}${userId}`) === "1";
  } catch {
    return false;
  }
}

function markPromptedThisTab(userId: number): void {
  try {
    sessionStorage.setItem(`${PROMPTED_PREFIX}${userId}`, "1");
  } catch { /* ignore */ }
}

export function progressAccountKey(userId: number, username: string, profileId: string): string {
  return profileId ? `${userId}:${username}@${profileId}` : `${userId}:${username}`;
}

interface ProfilesState {
  userId: number | null;
  loaded: boolean;
  loadFailed: boolean;
  ownerName: string;
  ownerColor: ProfileColor;
  ownerHasPin: boolean;
  ownerUnlocked: boolean;
  promptOnOpen: boolean;
  items: FamilyProfile[];
  activeId: string;
  activeLocked: boolean;
  switcherOpen: boolean;
  managerOpen: boolean;
  boot: (userId: number, username: string) => Promise<void>;
  prepare: (userId: number) => string;
  reset: () => void;
  openSwitcher: () => void;
  closeSwitcher: () => void;
  openManager: () => void;
  closeManager: () => void;
  unlockOwner: (pin: string) => Promise<void>;
  switchProfile: (profileId: string, pin?: string, navigate?: (to: string) => void) => Promise<"ok" | "need_pin">;
  saveOwner: (req: SaveOwnerReq) => Promise<void>;
  saveProfile: (req: SaveProfileReq) => Promise<void>;
  deleteProfile: (id: string) => Promise<void>;
  applySnapshot: (snap: ProfilesSnapshot, explicitOwnerToken?: string) => void;
}

export const useProfiles = create<ProfilesState>((set, getState) => ({
  userId: null,
  loaded: false,
  loadFailed: false,
  ownerName: "",
  ownerColor: "lime",
  ownerHasPin: false,
  ownerUnlocked: true,
  promptOnOpen: false,
  items: [],
  activeId: "",
  activeLocked: false,
  switcherOpen: false,
  managerOpen: false,

  reset() {
    setProfileHeaders({ id: "", token: "", ownerToken: "" });
    scopePins("");
    set({
      userId: null,
      loaded: false,
      loadFailed: false,
      ownerName: "",
      ownerColor: "lime",
      ownerHasPin: false,
      ownerUnlocked: true,
      promptOnOpen: false,
      items: [],
      activeId: "",
      activeLocked: false,
      switcherOpen: false,
      managerOpen: false,
    });
  },

  applySnapshot(snap, explicitOwnerToken) {
    const uid = getState().userId;
    const curActive = getState().activeId;
    const ownerUnlocked = !snap.owner_has_pin || snap.owner_unlocked;
    const ownerTok = ownerUnlocked && snap.owner_has_pin
      ? explicitOwnerToken ?? snap.owner_token ?? (uid ? readToken(uid, "") : "") : "";
    if (uid) writeToken(uid, "", ownerTok);
    const target = curActive ? snap.items.find(p => p.id === curActive) : null;
    const retired = !!curActive && !target;
    const activeLocked = curActive
      ? retired || snap.active_unlocked === false || (!!target?.has_pin && (!uid || !readToken(uid, curActive)))
      : !ownerUnlocked;
    if (activeLocked && uid && curActive) writeToken(uid, curActive, "");
    if (activeLocked) {
      const me = useSession.getState().me;
      if (retired && me && me.id === uid) discardPendingProgress(progressAccountKey(me.id, me.username, curActive));
      clearAdultSession();
      forgetPasswords();
      syncProgress(null);
      queryClient.clear();
    }
    const activeTok = curActive ? (uid ? readToken(uid, curActive) : "") : ownerTok;
    setProfileHeaders({ id: curActive, token: activeTok, ownerToken: ownerTok });
    set({
      loaded: true,
      loadFailed: false,
      ownerName: snap.owner_name,
      ownerColor: snap.owner_color || "lime",
      ownerHasPin: snap.owner_has_pin,
      ownerUnlocked,
      activeLocked,
      ...(activeLocked ? { switcherOpen: true, managerOpen: false } : {}),
      promptOnOpen: snap.prompt_on_open,
      items: snap.items ?? [],
      activeId: curActive,
    });
  },

  prepare(userId) {
    const savedId = readStoredActive(userId);
    const savedTok = readToken(userId, savedId);
    const ownerTok = readToken(userId, "");
    setProfileHeaders({ id: savedId, token: savedTok, ownerToken: ownerTok });
    scopePins(savedId);
    set({ userId, activeId: savedId, loaded: false, loadFailed: false });
    return savedId;
  },

  async boot(userId, _username) {
    getState().prepare(userId);
    const selected = getState().activeId;
    try {
      const snap = await profilesApi.list();
      if (getState().userId !== userId || getState().activeId !== selected) return;
      getState().applySnapshot(snap);
      const needsPin = getState().activeLocked;
      const shouldPrompt =
        needsPin ||
        (snap.prompt_on_open && snap.items.length > 0 && !hasPromptedThisTab(userId));
      if (shouldPrompt) {
        set({ switcherOpen: true });
      }
      markPromptedThisTab(userId);
    } catch {
      if (getState().userId === userId && getState().activeId === selected) {
        syncProgress(null);
        set({ loaded: true, loadFailed: true, activeLocked: true, switcherOpen: false, managerOpen: false });
      }
    }
  },

  openSwitcher() {
    set({ switcherOpen: true });
  },

  closeSwitcher() {
    if (getState().activeLocked) return;
    set({ switcherOpen: false });
  },

  openManager() {
    const st = getState();
    if (st.activeLocked || (st.activeId && !st.ownerHasPin)) {
      set({ switcherOpen: true, managerOpen: false });
      return;
    }
    set({ managerOpen: true, switcherOpen: false });
  },

  closeManager() {
    set({ managerOpen: false });
  },

  async unlockOwner(pin) {
    const uid = getState().userId;
    if (!uid) return;
    const res = await profilesApi.unlock("", pin);
    if (getState().userId !== uid) return;
    writeToken(uid, "", res.token);
    const activeId = getState().activeId;
    setProfileHeaders({
      id: activeId,
      token: activeId === "" ? res.token : readToken(uid, activeId),
      ownerToken: res.token,
    });
    // A locked selector snapshot omits private assignments. Fetch the
    // owner's management view before enabling edits.
    const snap = await profilesApi.list();
    if (getState().userId !== uid || getState().activeId !== activeId) return;
    getState().applySnapshot(snap);
  },

  async switchProfile(profileId, pin, navigate) {
    const { userId, items, ownerHasPin, activeId, activeLocked } = getState();
    if (!userId) return "ok";
    const target = profileId ? items.find(p => p.id === profileId) : undefined;
    if (target?.scope_unavailable) throw new Error("档案的目录范围已变更，请由主档案重新设置");
    if (profileId && !target) throw new Error("档案已变更，请重新选择");

    const needsPin = profileId === "" ? ownerHasPin : !!target?.has_pin;
    let token = readToken(userId, profileId);

    // Only reuse proof for the *current* unlocked profile. Another profile's
    // stored token may have expired or been revoked while it was inactive.
    if (needsPin && (pin || !token || activeLocked || profileId !== activeId)) {
      if (!pin) return "need_pin";
      const res = await profilesApi.unlock(profileId, pin);
      if (getState().userId !== userId || getState().activeId !== activeId) throw new Error("账号或档案已变更");
      token = res.token;
      writeToken(userId, profileId, token);
    }

    await flushProgress();
    if (getState().userId !== userId || getState().activeId !== activeId) throw new Error("账号或档案已变更");

    if (profileId !== "") writeToken(userId, "", "");
    clearAdultSession();
    forgetPasswords();
    queryClient.clear();
    writeStoredActive(userId, profileId);

    const ownerTok = profileId === "" ? token : "";
    setProfileHeaders({ id: profileId, token, ownerToken: ownerTok });
    scopePins(profileId);

    set({
      activeId: profileId,
      activeLocked: false,
      ownerUnlocked: profileId === "" ? true : !ownerHasPin,
      switcherOpen: false,
    });

    const me = useSession.getState().me;
    if (me) {
      syncProgress(progressAccountKey(me.id, me.username, profileId));
    }

    const updatedMe = await auth.me().catch(() => null);
    if (getState().userId !== userId || getState().activeId !== profileId) return "ok";
    if (updatedMe) {
      useSession.setState({ me: updatedMe });
    }

    void queryClient.invalidateQueries();

    if (navigate) {
      if (target?.kids) {
        navigate("/@library");
      } else if (profileId !== "" && (window.location.pathname.includes("/@space") || window.location.pathname.includes("/@private") || window.location.pathname.includes("/@manage"))) {
        navigate("/");
      }
    }
    return "ok";
  },

  async saveOwner(req) {
    const { userId: requestUID, activeId } = getState();
    const snap = await profilesApi.saveOwner(req);
    if (getState().userId !== requestUID || getState().activeId !== activeId) return;
    const uid = getState().userId;
    if (uid && req.clear_pin) {
      writeToken(uid, "", "");
    }
    getState().applySnapshot(snap, snap.owner_token);
  },

  async saveProfile(req) {
    const { userId: requestUID, activeId } = getState();
    const snap = await profilesApi.saveProfile(req);
    if (getState().userId !== requestUID || getState().activeId !== activeId) return;
    getState().applySnapshot(snap);
  },

  async deleteProfile(id) {
    const { userId: requestUID, activeId } = getState();
    const snap = await profilesApi.deleteProfile(id);
    if (getState().userId !== requestUID || getState().activeId !== activeId) return;
    const uid = getState().userId;
    if (uid) writeToken(uid, id, "");
    const me = useSession.getState().me;
    if (me && me.id === uid) discardPendingProgress(progressAccountKey(me.id, me.username, id));
    // Keep the retired ID until the user explicitly picks a valid replacement.
    // Never flush member progress after changing headers to primary.
    getState().applySnapshot(snap);
  },
}));

onProfileLocked(scope => {
  const st = useProfiles.getState();
  const uid = st.userId;
  if (!uid) return;
  const owner = scope === "owner" || !st.activeId;
  writeToken(uid, owner ? "" : st.activeId, "");
  setProfileHeaders({ id: st.activeId, token: readToken(uid, st.activeId), ownerToken: readToken(uid, "") });
  const activeLocked = scope === "active" || !st.activeId;
  if (activeLocked) {
    clearAdultSession();
    forgetPasswords();
    syncProgress(null);
    queryClient.clear();
  }
  useProfiles.setState({
    ...(owner ? { ownerUnlocked: false } : {}),
    ...(activeLocked ? { activeLocked: true, switcherOpen: true, managerOpen: false } : {}),
  });
  if (activeLocked && st.activeId) {
    // Refresh names/availability when another device removed or reconfigured
    // this member. Ignore a response arriving after another selection/unlock.
    void profilesApi.list().then(snap => {
      const now = useProfiles.getState();
      if (now.userId === uid && now.activeId === st.activeId && now.activeLocked) now.applySnapshot(snap);
    }).catch(() => undefined);
  }
});

export function activeProfileOf(state: Pick<ProfilesState, "activeId" | "items">): FamilyProfile | null {
  if (!state.activeId) return null;
  return state.items.find(p => p.id === state.activeId) ?? null;
}
