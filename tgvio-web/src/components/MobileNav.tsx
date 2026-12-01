import { FilmReelIcon, FolderIcon, LockKeyIcon, MagnetIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { adult } from "../api/adult";
import { useLibraryScope } from "../hooks/useLibraryScope";
import { useResourceRoot } from "../hooks/useResourceRoot";
import { isGuest } from "../lib/perm";
import { useSession } from "../stores/session";
import { useUi } from "../stores/ui";

/**
 * Compact thumb-zone tab bar on mobile (<sm) for 1-tap switching between
 * Files, Cinema Library, Resource Finder, and Private Vault.
 */
export function MobileNav() {
  const [location, navigate] = useLocation();
  const status = useSession(s => s.status);
  const me = useSession(s => s.me);
  const viewerOpen = useUi(s => !!s.viewer);
  const paletteOpen = useUi(s => s.palette);
  const dialogOpen = useUi(s => !!s.dialog);
  const selectionCount = useUi(s => s.selected.size);
  const library = useLibraryScope();
  const resourceRoot = useResourceRoot();

  const adultStatus = useQuery({
    queryKey: ["adult-status"],
    queryFn: adult.status,
    enabled: status === "ready" && !!me && !isGuest(me),
    staleTime: 5 * 60_000,
    retry: false,
  });

  // Hide on login, public share, manage pages, or when an overlay/selection dock is active
  if (
    status !== "ready" ||
    !me ||
    isGuest(me) ||
    location.startsWith("/@login") ||
    location.startsWith("/@s/") ||
    location.startsWith("/@manage") ||
    viewerOpen ||
    paletteOpen ||
    dialogOpen ||
    selectionCount > 0
  ) {
    return null;
  }

  const isFiles = !location.startsWith("/@");
  const isLibrary = location === "/@library" || location.startsWith("/@library?");
  const isPrivate = location === "/@private" || location.startsWith("/@private?");
  const showPrivate = !!(adultStatus.data?.enabled && !adultStatus.data?.hide_nav);

  return (
    <nav
      aria-label="底部导航"
      className="glass fixed inset-x-3 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-30 mx-auto flex h-13 max-w-[420px] items-center justify-around rounded-[18px] px-1.5 hairline sm:hidden"
      style={{ boxShadow: "var(--shadow-float)" }}
    >
      <button type="button" onClick={() => navigate("/")}
        className={`flex flex-1 flex-col items-center justify-center gap-0.5 rounded-[12px] py-1.5 text-[10.5px] transition-colors ${isFiles ? "text-accent-text font-medium" : "text-muted"}`}>
        <FolderIcon size={19} weight={isFiles ? "fill" : "regular"} />
        <span>文件</span>
      </button>
      {library.enabled && (
        <button type="button" onClick={() => navigate("/@library")}
          className={`flex flex-1 flex-col items-center justify-center gap-0.5 rounded-[12px] py-1.5 text-[10.5px] transition-colors ${isLibrary ? "text-accent-text font-medium" : "text-muted"}`}>
          <FilmReelIcon size={19} weight={isLibrary ? "fill" : "regular"} />
          <span>影院</span>
        </button>
      )}
      {resourceRoot.enabled && (
        <button type="button"
          onClick={() => useUi.getState().openDialog({ kind: "resources", base: resourceRoot.folder })}
          className="flex flex-1 flex-col items-center justify-center gap-0.5 rounded-[12px] py-1.5 text-[10.5px] text-muted transition-colors active:text-accent-text">
          <MagnetIcon size={19} />
          <span>找资源</span>
        </button>
      )}
      {showPrivate && (
        <button type="button" onClick={() => navigate("/@private")}
          className={`flex flex-1 flex-col items-center justify-center gap-0.5 rounded-[12px] py-1.5 text-[10.5px] transition-colors ${isPrivate ? "text-accent-text font-medium" : "text-muted"}`}>
          <LockKeyIcon size={19} weight={isPrivate ? "fill" : "regular"} />
          <span>私密</span>
        </button>
      )}
    </nav>
  );
}
