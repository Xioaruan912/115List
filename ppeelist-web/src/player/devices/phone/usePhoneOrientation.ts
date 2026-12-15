import { useCallback, useEffect, useLayoutEffect, useState } from "react";

export function usePhoneOrientation({
  defaultLandscape,
  isVerticalVideo,
  onLandscapeChange,
  onManualPortraitChange,
  onFullscreenSync,
}: {
  defaultLandscape: boolean;
  isVerticalVideo: boolean;
  onLandscapeChange?: (on: boolean) => void;
  onManualPortraitChange?: (manualPortrait: boolean) => void;
  onFullscreenSync: (on: boolean) => void;
}) {
  const [cssLandscape, setCssLandscape] = useState(() =>
    Boolean(defaultLandscape && typeof window !== "undefined" && window.innerHeight > window.innerWidth),
  );

  const setRotatedLandscape = useCallback((on: boolean): void => {
    setCssLandscape(on);
    onFullscreenSync(on);
    onLandscapeChange?.(on);
  }, [onFullscreenSync, onLandscapeChange]);

  useLayoutEffect(() => {
    if (cssLandscape) {
      onFullscreenSync(true);
      onLandscapeChange?.(true);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const syncOrientation = (): void => {
      if (!defaultLandscape || isVerticalVideo) {
        if (isVerticalVideo && cssLandscape) setRotatedLandscape(false);
        return;
      }
      const portraitNow = window.innerHeight > window.innerWidth;
      if (portraitNow && !cssLandscape) setRotatedLandscape(true);
      else if (!portraitNow && cssLandscape) setRotatedLandscape(false);
    };
    syncOrientation();
    window.addEventListener("resize", syncOrientation);
    window.addEventListener("orientationchange", syncOrientation);
    return () => {
      window.removeEventListener("resize", syncOrientation);
      window.removeEventListener("orientationchange", syncOrientation);
    };
  }, [defaultLandscape, isVerticalVideo, cssLandscape, setRotatedLandscape]);

  useEffect(() => () => { onLandscapeChange?.(false); }, [onLandscapeChange]);

  const toggleLandscapeOrPortrait = useCallback(() => {
    if (cssLandscape) {
      onManualPortraitChange?.(true);
      setRotatedLandscape(false);
      return true;
    }
    if (typeof window !== "undefined" && window.innerHeight > window.innerWidth) {
      onManualPortraitChange?.(false);
      setRotatedLandscape(true);
      return true;
    }
    return false;
  }, [cssLandscape, onManualPortraitChange, setRotatedLandscape]);

  return { cssLandscape, setRotatedLandscape, toggleLandscapeOrPortrait };
}
