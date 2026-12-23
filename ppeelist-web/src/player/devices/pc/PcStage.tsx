import { useEffect, useRef, type MouseEvent } from "react";
import type { Phase } from "../../shared/types";

/**
 * PC mouse-only interactive stage:
 * - Single click toggles play/pause (or closes open popovers/drawers/context menu)
 * - Double click toggles fullscreen
 * - Right click opens custom frosted context menu
 * - Zero touch swipe or gesture-brightness logic
 */
export function PcStage({
  locked,
  phase,
  episodeDrawerOpen,
  anyMenuOpen,
  contextMenuOpen = false,
  onCloseEpisodeDrawer,
  closeAllMenus,
  onCloseContextMenu,
  onOpenContextMenu,
  onTogglePlay,
  onToggleFullscreen,
}: {
  locked: boolean;
  phase: Phase;
  episodeDrawerOpen: boolean;
  anyMenuOpen: boolean;
  contextMenuOpen?: boolean;
  onCloseEpisodeDrawer: () => void;
  closeAllMenus: () => void;
  onCloseContextMenu?: () => void;
  onOpenContextMenu?: (pos: { x: number; y: number }) => void;
  onTogglePlay: () => void;
  onToggleFullscreen: () => void;
}) {
  const clickTimerRef = useRef(0);
  useEffect(() => () => clearTimeout(clickTimerRef.current), []);

  const onClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (locked) return;
    if (phase !== "ready" && phase !== "loading") return;
    if (contextMenuOpen) {
      onCloseContextMenu?.();
      return;
    }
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
      data-testid="pc-stage"
      className="absolute inset-0"
      onClick={onClick}
      onContextMenu={event => {
        if (locked || !onOpenContextMenu) return;
        event.preventDefault();
        event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        onOpenContextMenu({
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
        });
      }}
      onDoubleClick={event => {
        if (locked) return;
        event.preventDefault();
        clearTimeout(clickTimerRef.current);
        onToggleFullscreen();
      }}
    />
  );
}
