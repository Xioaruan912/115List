import { FilmReelIcon, FolderIcon, StackIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useLocation } from "wouter";
import { adult } from "../api/adult";
import { useLibraryScope } from "../hooks/useLibraryScope";
import { useIsMobile } from "../hooks/useMedia";
import { useStealthTrigger } from "../hooks/useStealthTrigger";
import { isGuest } from "../lib/perm";
import { activeProfileOf, useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { useUi } from "../stores/ui";

/**
 * Files provide their local actions. The app-level instance serves the
 * library only, so a phone never gets overlapping fixed bottom bars.
 */
export function MobileNav({ fileActions }: { fileActions?: ReactNode } = {}) {
  const mobile = useIsMobile();
  const [location, navigate] = useLocation();
  const status = useSession(s => s.status);
  const me = useSession(s => s.me);
  const viewerOpen = useUi(s => !!s.viewer);
  const paletteOpen = useUi(s => s.palette);
  const dialogOpen = useUi(s => !!s.dialog);
  const selectionCount = useUi(s => s.selected.size);
  const library = useLibraryScope();
  const activeProfileId = useProfiles(s => s.activeId);
  const profileItems = useProfiles(s => s.items);
  const activeLocked = useProfiles(s => s.activeLocked);
  const profilesLoaded = useProfiles(s => s.loaded);
  const profilesFailed = useProfiles(s => s.loadFailed);
  const isKids = !!activeProfileOf({ activeId: activeProfileId, items: profileItems })?.kids;
  const guest = isGuest(me);
  const isFiles = !!fileActions;
  const isLibrary = location === "/@library" || location.startsWith("/@library?");

  const adultStatus = useQuery({
    queryKey: ["adult-status"],
    queryFn: adult.status,
    enabled: mobile && (isFiles || isLibrary) && status === "ready" && !!me && !guest && profilesLoaded && !profilesFailed && !activeLocked && !activeProfileId,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const cinemaHold = useStealthTrigger(!activeProfileId && !!adultStatus.data?.enabled, () => navigate("/@space"));

  if (
    !mobile ||
    status !== "ready" ||
    !me ||
    (!isFiles && (!isLibrary || guest || dialogOpen)) ||
    (!guest && (!profilesLoaded || profilesFailed || activeLocked)) ||
    viewerOpen ||
    paletteOpen ||
    selectionCount > 0
  ) {
    return null;
  }

  const showExplicit = !guest && !activeProfileId && !!(adultStatus.data?.enabled && !adultStatus.data?.hide_nav);

  return (
    <nav
      aria-label="底部导航"
      data-mobile-filebar
      className="glass fixed inset-x-3 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-30 mx-auto flex min-h-13 max-w-[420px] items-center justify-around rounded-[18px] px-1.5 hairline sm:hidden"
      style={{ boxShadow: "var(--shadow-float)" }}
    >
      <button type="button" onClick={() => navigate("/")} aria-current={isFiles ? "page" : undefined}
        className={`flex min-h-11 min-w-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-[12px] text-[12px] transition-colors ${isFiles ? "text-accent-text font-medium" : "text-muted"}`}>
        <FolderIcon size={19} weight={isFiles ? "fill" : "regular"} />
        <span>文件</span>
      </button>
      {!guest && library.enabled && (
        <button type="button" aria-current={isLibrary ? "page" : undefined}
          {...cinemaHold.pointerProps}
          onClick={() => cinemaHold.handleClick(() => navigate("/@library"))}
          className={`flex min-h-11 min-w-11 flex-1 select-none flex-col items-center justify-center gap-0.5 rounded-[12px] text-[12px] transition-colors ${isLibrary ? "text-accent-text font-medium" : "text-muted"}`}>
          <FilmReelIcon size={19} weight={isLibrary ? "fill" : "regular"} />
          <span>片库</span>
        </button>
      )}
      {showExplicit && !isKids && (
        <button type="button" onClick={() => navigate("/@space")}
          className="flex min-h-11 min-w-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-[12px] text-[12px] text-muted transition-colors">
          <StackIcon size={19} />
          <span>扩展</span>
        </button>
      )}
      {fileActions}
    </nav>
  );
}
