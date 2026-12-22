import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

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
  const manualPortraitRef = useRef(false);
  const [cssLandscape, setCssLandscape] = useState(() =>
    Boolean(defaultLandscape && typeof window !== "undefined" && window.innerHeight > window.innerWidth),
  );
  const cssLandscapeRef = useRef(cssLandscape);
  cssLandscapeRef.current = cssLandscape;

  const setRotatedLandscape = useCallback((on: boolean): void => {
    cssLandscapeRef.current = on;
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
        if (isVerticalVideo && cssLandscapeRef.current) setRotatedLandscape(false);
        return;
      }
      const portraitNow = window.innerHeight > window.innerWidth;
      if (!portraitNow) {
        manualPortraitRef.current = false;
        if (cssLandscapeRef.current) setRotatedLandscape(false);
      } else if (!cssLandscapeRef.current && !manualPortraitRef.current) {
        setRotatedLandscape(true);
      }
    };
    syncOrientation();
    window.addEventListener("resize", syncOrientation);
    window.addEventListener("orientationchange", syncOrientation);
    return () => {
      window.removeEventListener("resize", syncOrientation);
      window.removeEventListener("orientationchange", syncOrientation);
    };
  }, [defaultLandscape, isVerticalVideo, setRotatedLandscape]);

  useEffect(() => () => { onLandscapeChange?.(false); }, [onLandscapeChange]);

  const toggleLandscapeOrPortrait = useCallback(() => {
    if (cssLandscapeRef.current) {
      manualPortraitRef.current = true;
      onManualPortraitChange?.(true);
      setRotatedLandscape(false);
      return true;
    }
    if (typeof window !== "undefined" && window.innerHeight > window.innerWidth) {
      manualPortraitRef.current = false;
      onManualPortraitChange?.(false);
      setRotatedLandscape(true);
      return true;
    }
    return false;
  }, [onManualPortraitChange, setRotatedLandscape]);

  return { cssLandscape, setRotatedLandscape, toggleLandscapeOrPortrait };
}
