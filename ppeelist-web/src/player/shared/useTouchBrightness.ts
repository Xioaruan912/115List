import { useCallback, useEffect, useRef, useState } from "react";
import { loadSessionBrightness, loadSideGestures, saveSessionBrightness, saveSideGestures } from "../../lib/playerPrefs";

export interface TouchBrightnessController {
  brightness: number;
  sideGestures: boolean;
  brightnessHud: number | null;
  toggleSideGestures: () => void;
  setSideGesturesEnabled: (on: boolean) => void;
  resetBrightness: () => void;
  beginGesture: () => number;
  moveGesture: (startLevel: number, localY: number, stageHeight: number) => void;
  endGesture: () => void;
}

/**
 * Touch gesture brightness controller strictly for iPad and Phone workspaces.
 * PC workspaces never import or mount this hook so desktop playback never alters
 * video brightness or disables GPU video overlays.
 */
export function useTouchBrightness(): TouchBrightnessController {
  const [brightness, setBrightness] = useState(loadSessionBrightness);
  const [sideGestures, setSideGestures] = useState(loadSideGestures);
  const [brightnessHud, setBrightnessHud] = useState<number | null>(null);
  const hudTimerRef = useRef(0);

  useEffect(() => () => clearTimeout(hudTimerRef.current), []);

  const toggleSideGestures = useCallback(() => {
    setSideGestures(prev => {
      const next = !prev;
      saveSideGestures(next);
      return next;
    });
  }, []);

  const setSideGesturesEnabled = useCallback((on: boolean) => {
    setSideGestures(on);
    saveSideGestures(on);
  }, []);

  const resetBrightness = useCallback(() => {
    const next = saveSessionBrightness(1);
    setBrightness(next);
  }, []);

  const beginGesture = useCallback(() => brightness, [brightness]);

  const moveGesture = useCallback((startLevel: number, localY: number, stageHeight: number) => {
    clearTimeout(hudTimerRef.current);
    const level = saveSessionBrightness(startLevel - localY / Math.max(160, stageHeight));
    setBrightness(level);
    setBrightnessHud(level);
  }, []);

  const endGesture = useCallback(() => {
    clearTimeout(hudTimerRef.current);
    hudTimerRef.current = window.setTimeout(() => setBrightnessHud(null), 550);
  }, []);

  return {
    brightness,
    sideGestures,
    brightnessHud,
    toggleSideGestures,
    setSideGesturesEnabled,
    resetBrightness,
    beginGesture,
    moveGesture,
    endGesture,
  };
}
