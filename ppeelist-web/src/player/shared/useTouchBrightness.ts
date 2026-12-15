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
export function useTouchBrightness(privatePrefs?:{level:number;get:()=>{light:boolean};set:(patch:{light:boolean})=>void}): TouchBrightnessController {
  const [brightness, setBrightness] = useState(()=>privatePrefs?.level??loadSessionBrightness());
  const [sideGestures, setSideGestures] = useState(()=>privatePrefs?.get().light??loadSideGestures());
  const [brightnessHud, setBrightnessHud] = useState<number | null>(null);
  const hudTimerRef = useRef(0);

  useEffect(() => () => clearTimeout(hudTimerRef.current), []);

  const toggleSideGestures = useCallback(() => {
    setSideGestures(prev => {
      const next = !prev;
      if(privatePrefs)privatePrefs.set({light:next});else saveSideGestures(next);
      return next;
    });
  }, [privatePrefs]);

  const setSideGesturesEnabled = useCallback((on: boolean) => {
    setSideGestures(on);
    if(privatePrefs)privatePrefs.set({light:on});else saveSideGestures(on);
  }, [privatePrefs]);

  const resetBrightness = useCallback(() => {
    const next = privatePrefs?(privatePrefs.level=1):saveSessionBrightness(1);
    setBrightness(next);
  }, [privatePrefs]);

  const beginGesture = useCallback(() => brightness, [brightness]);

  const moveGesture = useCallback((startLevel: number, localY: number, stageHeight: number) => {
    clearTimeout(hudTimerRef.current);
    const value=startLevel-localY/Math.max(160,stageHeight);
    const level = privatePrefs?(privatePrefs.level=Math.min(1,Math.max(.2,value))):saveSessionBrightness(value);
    setBrightness(level);
    setBrightnessHud(level);
  }, [privatePrefs]);

  const endGesture = useCallback(() => {
    clearTimeout(hudTimerRef.current);
    hudTimerRef.current = window.setTimeout(() => setBrightnessHud(null), 550);
  }, [privatePrefs]);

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
