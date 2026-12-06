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
import { flushProgress, syncProgress } from "../lib/progress";
import { queryClient } from "../lib/query";
import { scopePins } from "./pins";
import { useSession } from "./session";

const ACTIVE_PREFIX = "tgvio-web:profile:";
const TOKEN_PREFIX = "tgvio-web:ptok:";
const PROMPTED_PREFIX = "tgvio-web:pprompt:";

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
  ownerName: string;
  ownerColor: ProfileColor;
  ownerHasPin: boolean;
  ownerUnlocked: boolean;
  promptOnOpen: boolean;
  items: FamilyProfile[];
  activeId: string;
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
  ownerName: "",
  ownerColor: "lime",
  ownerHasPin: false,
  ownerUnlocked: true,
  promptOnOpen: false,
  items: [],
  activeId: "",
  switcherOpen: false,
  managerOpen: false,

  reset() {
    setProfileHeaders({ id: "", token: "", ownerToken: "" });
    scopePins("");
    set({
      userId: null,
      loaded: false,
      ownerName: "",
      ownerColor: "lime",
      ownerHasPin: false,
      ownerUnlocked: true,
      promptOnOpen: false,
      items: [],
      activeId: "",
      switcherOpen: false,
      managerOpen: false,
    });
  },

  applySnapshot(snap, explicitOwnerToken) {
    const uid = getState().userId;
    const ownerTok = explicitOwnerToken ?? snap.owner_token ?? (uid ? readToken(uid, "") : "");
    if (uid && (explicitOwnerToken || snap.owner_token)) {
      writeToken(uid, "", explicitOwnerToken ?? snap.owner_token ?? "");
    }
    const curActive = getState().activeId;
    const stillValid = curActive === "" || snap.items.some(p => p.id === curActive);
    const nextActive = stillValid ? curActive : "";
    if (uid && !stillValid) writeStoredActive(uid, "");
    const activeTok = uid ? readToken(uid, nextActive) : "";
    setProfileHeaders({ id: nextActive, token: activeTok, ownerToken: ownerTok });
    set({
      loaded: true,
      ownerName: snap.owner_name,
      ownerColor: snap.owner_color || "lime",
      ownerHasPin: snap.owner_has_pin,
      ownerUnlocked: snap.owner_unlocked || !!ownerTok || !snap.owner_has_pin,
      promptOnOpen: snap.prompt_on_open,
      items: snap.items ?? [],
      activeId: nextActive,
    });
  },

  prepare(userId) {
    const savedId = readStoredActive(userId);
    const savedTok = readToken(userId, savedId);
    const ownerTok = readToken(userId, "");
    setProfileHeaders({ id: savedId, token: savedTok, ownerToken: ownerTok });
    scopePins(savedId);
    set({ userId, activeId: savedId });
    return savedId;
  },

  async boot(userId, username) {
    getState().prepare(userId);
    try {
      const snap = await profilesApi.list();
      if (getState().userId !== userId) return;
      const prevActive = getState().activeId;
      getState().applySnapshot(snap);
      const validId = getState().activeId;
      if (validId !== prevActive) {
        scopePins(validId);
        syncProgress(progressAccountKey(userId, username, validId));
      }
      const activeProf = snap.items.find(p => p.id === validId);
      const needsPin = validId === ""
        ? snap.owner_has_pin && !readToken(userId, "")
        : !!activeProf?.has_pin && !readToken(userId, validId);
      const shouldPrompt =
        needsPin ||
        (snap.prompt_on_open && snap.items.length > 0 && !hasPromptedThisTab(userId));
      if (shouldPrompt) {
        set({ switcherOpen: true });
      }
      markPromptedThisTab(userId);
    } catch {
      if (getState().userId === userId) {
        set({ loaded: true });
      }
    }
  },

  openSwitcher() {
    set({ switcherOpen: true });
  },

  closeSwitcher() {
    set({ switcherOpen: false });
  },

  openManager() {
    set({ managerOpen: true, switcherOpen: false });
  },

  closeManager() {
    set({ managerOpen: false });
  },

  async unlockOwner(pin) {
    const uid = getState().userId;
    if (!uid) return;
    const res = await profilesApi.unlock("", pin);
    writeToken(uid, "", res.token);
    const activeId = getState().activeId;
    setProfileHeaders({
      id: activeId,
      token: activeId === "" ? res.token : readToken(uid, activeId),
      ownerToken: res.token,
    });
    set({ ownerUnlocked: true });
  },

  async switchProfile(profileId, pin, navigate) {
    const { userId, items, ownerHasPin } = getState();
    if (!userId) return "ok";
    const target = profileId ? items.find(p => p.id === profileId) : undefined;
    if (profileId && !target) return "ok";

    const needsPin = profileId === "" ? ownerHasPin : !!target?.has_pin;
    let token = readToken(userId, profileId);

    if (needsPin && !token) {
      if (!pin) return "need_pin";
      const res = await profilesApi.unlock(profileId, pin);
      token = res.token;
      writeToken(userId, profileId, token);
    } else if (needsPin && pin) {
      const res = await profilesApi.unlock(profileId, pin);
      token = res.token;
      writeToken(userId, profileId, token);
    }

    // Switching away from owner revokes cached owner PIN token so kids cannot switch back without PIN.
    if (profileId !== "") {
      writeToken(userId, "", "");
    }

    await flushProgress();
    clearAdultSession();
    forgetPasswords();
    writeStoredActive(userId, profileId);

    const ownerTok = profileId === "" ? token : "";
    setProfileHeaders({ id: profileId, token, ownerToken: ownerTok });
    scopePins(profileId);

    set({
      activeId: profileId,
      ownerUnlocked: profileId === "" ? true : !ownerHasPin,
      switcherOpen: false,
    });

    const me = useSession.getState().me;
    if (me) {
      syncProgress(progressAccountKey(me.id, me.username, profileId));
    }

    const updatedMe = await auth.me().catch(() => null);
    if (updatedMe) {
      useSession.setState({ me: updatedMe });
    }

    queryClient.removeQueries({ queryKey: ["dir"] });
    queryClient.removeQueries({ queryKey: ["library"] });
    queryClient.removeQueries({ queryKey: ["library-scope"] });
    queryClient.removeQueries({ queryKey: ["watchlist"] });
    queryClient.removeQueries({ queryKey: ["adult-status"] });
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
    const snap = await profilesApi.saveOwner(req);
    const uid = getState().userId;
    if (uid && req.clear_pin) {
      writeToken(uid, "", "");
    }
    getState().applySnapshot(snap, snap.owner_token);
  },

  async saveProfile(req) {
    const snap = await profilesApi.saveProfile(req);
    getState().applySnapshot(snap);
  },

  async deleteProfile(id) {
    const snap = await profilesApi.deleteProfile(id);
    const uid = getState().userId;
    if (uid) writeToken(uid, id, "");
    const wasActive = getState().activeId === id;
    getState().applySnapshot(snap);
    if (wasActive) {
      await getState().switchProfile("");
    }
  },
}));

onProfileLocked(() => {
  const st = useProfiles.getState();
  if (st.userId) {
    st.openSwitcher();
  }
});

export function activeProfileOf(state: Pick<ProfilesState, "activeId" | "items">): FamilyProfile | null {
  if (!state.activeId) return null;
  return state.items.find(p => p.id === state.activeId) ?? null;
}
