import { create } from "zustand";
import * as auth from "../api/auth";
import { applyTouchIcon } from "../lib/brand";
import { onUnauthorized, setToken } from "../lib/api";
import { queryClient } from "../lib/query";
import type { Me, Settings } from "../lib/types";
import { reason } from "../lib/errors";
import { forgetPasswords } from "../hooks/useDir";
import { setProfileHeaders } from "../lib/api";
import { syncProgress } from "../lib/progress";
import { isGuest } from "../lib/perm";
import { progressAccountKey, useProfiles } from "./profiles";
import { useMiniVideo } from "./miniVideo";

type Status = "loading" | "ready" | "login" | "error";

interface SessionState {
  status: Status;
  me: Me | null;
  settings: Settings;
  error: string;
  boot: () => Promise<void>;
  signIn: (username: string, password: string, otp: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Drop any (expired) token and carry on as the guest account, when the site allows guests. */
  browseAsGuest: () => Promise<void>;
}

let sessionGeneration = 0;

// Account authentication is enough to display the picker, not enough to
// select a profile's media. Establish the server's current policy before any
// sync using the selected identity (including the legacy browser migration).
async function resolveSessionProfile(me: Me, generation: number): Promise<Me> {
  if (isGuest(me)) {
    useProfiles.getState().reset();
    syncProgress(null);
    return me;
  }
  await useProfiles.getState().boot(me.id, me.username);
  if (generation !== sessionGeneration) return me;
  const profile = useProfiles.getState();
  if (profile.activeLocked || profile.loadFailed) return me;
  let resolved = me;
  if (profile.activeId || profile.ownerHasPin) {
    resolved = await auth.me();
    if (generation !== sessionGeneration || useProfiles.getState().activeId !== profile.activeId) return me;
  }
  syncProgress(progressAccountKey(me.id, me.username, profile.activeId));
  return resolved;
}

export const useSession = create<SessionState>((set, getState) => ({
  status: "loading",
  me: null,
  settings: {},
  error: "",
  async boot() {
    const generation = ++sessionGeneration;
    try {
      const settings = await auth.publicSettings().catch(() => ({} as Settings));
      if (generation !== sessionGeneration) return;
      set({ settings });
      if (settings.site_title) document.title = settings.site_title;
      void applyTouchIcon(settings);
      const me = await auth.me();
      if (generation !== sessionGeneration) return;
      const resolved = await resolveSessionProfile(me, generation);
      if (generation === sessionGeneration) set({ me: resolved, status: "ready", error: "" });
    } catch (error) {
      if (generation !== sessionGeneration) return;
      const message = error instanceof Error ? error.message : String(error);
      if (getState().status === "login") return; // the 401 handler already moved us
      set({ status: "login", me: null, error: /401|登录|token/i.test(message) ? "" : reason(error) });
    }
  },
  async signIn(username, password, otp) {
    const generation = ++sessionGeneration;
    const token = await auth.login(username, password, otp);
    if (generation !== sessionGeneration) return;
    syncProgress(null);
    useMiniVideo.getState().stop();
    useProfiles.getState().reset();
    setToken(token);
    // A guest's "/" is the guest's base folder: nothing seen before may be reused.
    queryClient.clear();
    const me = await auth.me();
    if (generation !== sessionGeneration) return;
    const resolved = await resolveSessionProfile(me, generation);
    if (generation === sessionGeneration) set({ me: resolved, status: "ready", error: "" });
  },
  async browseAsGuest() {
    const generation = ++sessionGeneration;
    useProfiles.getState().reset();
    useMiniVideo.getState().stop();
    syncProgress(null);
    setToken("");
    queryClient.clear();
    const me = await auth.me();
    if (generation !== sessionGeneration) return;
    set({ me, status: "ready", error: "" });
  },
  async signOut() {
    const generation = ++sessionGeneration;
    useProfiles.getState().reset();
    useMiniVideo.getState().stop();
    syncProgress(null);
    await auth.logout();
    if (generation !== sessionGeneration) return;
    setToken("");
    setProfileHeaders({ id: "", token: "", ownerToken: "" });
    forgetPasswords();
    queryClient.clear();
    set({ me: null, status: "login" });
  },
}));

onUnauthorized(() => {
  sessionGeneration++;
  useProfiles.getState().reset();
  useMiniVideo.getState().stop();
  syncProgress(null);
  setToken("");
  useSession.setState({ status: "login", me: null });
});
