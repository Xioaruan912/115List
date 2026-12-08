import { QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig, motion } from "motion/react";
import { lazy, Suspense, useEffect } from "react";
import { Redirect, Router, useLocation } from "wouter";
import { applyTheme } from "./components/theme";
import { MiniAudioPlayer } from "./components/MiniAudioPlayer";
import { MobileNav } from "./components/MobileNav";
import { NetworkBanner } from "./components/NetworkBanner";
import { ProfileModals } from "./components/Profiles";
import { Toaster } from "./components/Toaster";
import * as actions from "./lib/actions";
import { basePath } from "./lib/config";
import { decodePath } from "./lib/path";
import { isAdmin, isGuest } from "./lib/perm";
import { queryClient } from "./lib/query";
import { Browser } from "./pages/Browser";
import { Login } from "./pages/Login";
import { usePrefs } from "./stores/prefs";
import { activeProfileOf, useProfiles } from "./stores/profiles";
import { useSession } from "./stores/session";
import { onUploadFinished, useUploads } from "./stores/uploads";
import { measureDevice, useLite } from "./lib/lite";

const Manage = lazy(() => import("./pages/manage/Manage"));
const Library = lazy(() => import("./pages/Library"));
const AdultLibrary = lazy(() => import("./pages/AdultLibrary"));
// A share link's page (with its video player): only share links need it.
const SharePage = lazy(() => import("./pages/SharePage").then(m => ({ default: m.SharePage })));

onUploadFinished(dir => {
  // Batch: many small files finishing together refresh the folder once.
  clearTimeout((onUploadFinished as unknown as { timer?: number }).timer);
  (onUploadFinished as unknown as { timer?: number }).timer = window.setTimeout(() => void actions.reload(dir, false), 600);
});

/** A share page (/@s/<id>) owns its colours: light unless the visitor chose dark. */
const isShareRoute = (): boolean => window.location.pathname.includes("/@s/");

function Splash() {
  return (
    <div className="grid min-h-dvh place-items-center">
      <motion.span className="size-10 rounded-[12px] bg-accent"
        animate={{ scale: [1, 0.82, 1], rotate: [0, 90, 180] }} transition={{ duration: 1.2, repeat: Infinity, ease: "easeInOut" }} />
    </div>
  );
}

function Routes() {
  const [location] = useLocation();
  const status = useSession(state => state.status);
  const me = useSession(state => state.me);
  const activeId = useProfiles(state => state.activeId);
  const activeLocked = useProfiles(state => state.activeLocked);
  const loadFailed = useProfiles(state => state.loadFailed);
  const profilesLoaded = useProfiles(state => state.loaded);
  const items = useProfiles(state => state.items);
  const activeProf = activeProfileOf({ activeId, items });
  const pathname = decodePath(location);

  // Shares are public: whoever has the link sees them, signed in or not.
  if (location.startsWith("/@s/")) return <Suspense fallback={<Splash />}><SharePage /></Suspense>;
  if (status === "loading") return <Splash />;
  if (location.startsWith("/@login")) {
    return status === "ready" && !isGuest(me) ? <Redirect to="/" replace /> : <Login />;
  }
  if (status !== "ready") return <Redirect to={`/@login?redirect=${encodeURIComponent(location)}`} replace />;
  if (me && !isGuest(me)) {
    if (loadFailed) return <main className="grid min-h-dvh place-content-center gap-3 px-6 text-center">
      <p role="alert">观影档案暂时无法读取，尚未打开私人内容。</p>
      <button type="button" className="btn btn-line h-11" onClick={() => { void useSession.getState().boot(); }}>重试</button>
      <button type="button" className="btn btn-ghost h-11" onClick={() => { void useSession.getState().signOut(); }}>退出登录</button>
    </main>;
    if (!profilesLoaded || activeLocked) return <main className="min-h-dvh" aria-label="等待验证观影档案" />;
  }
  if (location === "/@library" || location.startsWith("/@library?")) return <Suspense fallback={<Splash />}><Library /></Suspense>;
  if (location === "/@space" || location.startsWith("/@space?") || location === "/@private" || location.startsWith("/@private?")) {
    if (activeId && !profilesLoaded) return <Splash />;
    if (activeId) return <Redirect to={activeProf?.kids ? "/@library" : "/"} replace />;
    return <Suspense fallback={<Splash />}><AdultLibrary /></Suspense>;
  }
  if (location.startsWith("/@manage")) {
    if (activeId && !profilesLoaded) return <Splash />;
    if (activeId || !isAdmin(me)) return <Redirect to={activeProf?.kids ? "/@library" : "/"} replace />;
    return <Suspense fallback={<Splash />}><Manage /></Suspense>;
  }
  return <Browser path={pathname} />;
}

export function App() {
  const boot = useSession(state => state.boot);
  const settings = useSession(state => state.settings);
  const theme = usePrefs(state => state.theme);

  useEffect(() => { void boot(); }, [boot]);
  useEffect(() => { useUploads.setState({ multipart: settings.multipart_enabled !== "false" }); }, [settings.multipart_enabled]);
  useEffect(() => {
    // A share brings its own palette (light by default), and sets it itself.
    if (isShareRoute()) return;
    applyTheme(theme);
    if (theme !== "system") return;
    const media = matchMedia("(prefers-color-scheme: dark)");
    const onChange = (): void => applyTheme("system");
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [theme]);

  // 精简动效 (lib/lite.ts): CSS drops blur, grain and drift under [data-motion="lite"].
  const lite = useLite();
  useEffect(() => { document.documentElement.dataset.motion = lite ? "lite" : "full"; }, [lite]);
  useEffect(() => { if (usePrefs.getState().motion === "auto") measureDevice(); }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion={lite ? "always" : "user"}>
        <Router base={basePath}>
          <Routes />
          <MobileNav />
          <ProfileModals />
        </Router>
        <NetworkBanner />
        <MiniAudioPlayer />
        <Toaster />
        {!lite && <div className="grain" aria-hidden />}
      </MotionConfig>
    </QueryClientProvider>
  );
}
