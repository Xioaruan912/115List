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
import { useProfiles } from "./profiles";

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
      if (!isGuest(me)) {
        const savedProf = useProfiles.getState().prepare(me.id);
        syncProgress(savedProf ? `${me.id}:${me.username}@${savedProf}` : `${me.id}:${me.username}`);
        void useProfiles.getState().boot(me.id, me.username).then(async () => {
          if (generation !== sessionGeneration) return;
          if (useProfiles.getState().activeId) {
            const refreshed = await auth.me().catch(() => null);
            if (refreshed && generation === sessionGeneration) set({ me: refreshed });
          }
        });
        set({ me, status: "ready", error: "" });
      } else {
        useProfiles.getState().reset();
        syncProgress(null);
        set({ me, status: "ready", error: "" });
      }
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
    setToken(token);
    // A guest's "/" is the guest's base folder: nothing seen before may be reused.
    queryClient.clear();
    const me = await auth.me();
    if (generation !== sessionGeneration) return;
    if (!isGuest(me)) {
      const savedProf = useProfiles.getState().prepare(me.id);
      syncProgress(savedProf ? `${me.id}:${me.username}@${savedProf}` : `${me.id}:${me.username}`);
      void useProfiles.getState().boot(me.id, me.username).then(async () => {
        if (generation !== sessionGeneration) return;
        if (useProfiles.getState().activeId) {
          const refreshed = await auth.me().catch(() => null);
          if (refreshed && generation === sessionGeneration) set({ me: refreshed });
        }
      });
      set({ me, status: "ready", error: "" });
    } else {
      useProfiles.getState().reset();
      syncProgress(null);
      set({ me, status: "ready", error: "" });
    }
  },
  async browseAsGuest() {
    const generation = ++sessionGeneration;
    useProfiles.getState().reset();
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
  syncProgress(null);
  setToken("");
  useSession.setState({ status: "login", me: null });
});
