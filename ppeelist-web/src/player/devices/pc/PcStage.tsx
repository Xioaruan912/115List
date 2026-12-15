import { useRef, type MouseEvent } from "react";
import type { Phase } from "../../shared/types";

/**
 * PC mouse-only interactive stage:
 * - Single click toggles play/pause (or closes open popovers/drawers)
 * - Double click toggles fullscreen
 * - Zero touch swipe or gesture-brightness logic
 */
export function PcStage({
  locked,
  phase,
  episodeDrawerOpen,
  anyMenuOpen,
  onCloseEpisodeDrawer,
  closeAllMenus,
  onTogglePlay,
  onToggleFullscreen,
}: {
  locked: boolean;
  phase: Phase;
  episodeDrawerOpen: boolean;
  anyMenuOpen: boolean;
  onCloseEpisodeDrawer: () => void;
  closeAllMenus: () => void;
  onTogglePlay: () => void;
  onToggleFullscreen: () => void;
}) {
  const clickTimerRef = useRef(0);

  const onClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (locked) return;
    if (phase !== "ready" && phase !== "loading") return;
    if (episodeDrawerOpen) {
      onCloseEpisodeDrawer();
      return;
    }
    if (anyMenuOpen) {
      closeAllMenus();
      return;
    }
    if (event.detail >= 2) {
      clearTimeout(clickTimerRef.current);
      return;
    }
    clearTimeout(clickTimerRef.current);
    clickTimerRef.current = window.setTimeout(() => { onTogglePlay(); }, 180);
  };

  return (
    <div
      className="absolute inset-0"
      onClick={onClick}
      onDoubleClick={event => {
        if (locked) return;
        event.preventDefault();
        clearTimeout(clickTimerRef.current);
        onToggleFullscreen();
      }}
    />
  );
}
