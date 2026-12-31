import { remoteDanmaku } from "../../../media/services/danmakuQuery";
import { loadOrPrewarmDanmaku, peekPrewarmedDanmaku } from "../../../lib/episodePrewarm";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DanmakuComment, DanmakuMatch, HighEnergyMarker } from "../../../api/danmaku";
import { buildShieldDanmaku, computeDanmakuHeatmap, detectClientHighEnergy, parseDanmakuFile } from "../../../lib/danmaku";
import {
  loadDanmakuDelay,
  loadDanmakuPrefs,
  saveDanmakuDelay,
  saveDanmakuPrefs,
  type DanmakuPrefs,
} from "../../../lib/playerPrefs";
import type { DanmakuIntegration } from "../../shared/types";

interface UseOrdinaryDanmakuArgs {
  path: string;
  password?: string;
  sidecarXmlUrl?: string;
  cloudReady: boolean;
  sensitiveMedia: boolean;
  rememberTrack: boolean;
  onNotice: (msg: string) => void;
  getTime?: () => number;
}

export function useOrdinaryDanmaku({
  path,
  password,
  sidecarXmlUrl,
  cloudReady,
  sensitiveMedia,
  rememberTrack,
  onNotice,
}: UseOrdinaryDanmakuArgs): DanmakuIntegration & {
  toggleEnabled: () => void;
  updateDuration: (dur: number) => void;
} {
  const remote = useMemo(() => remoteDanmaku(path, password ?? "", sensitiveMedia), [path, password, sensitiveMedia]);
  const [prefs, setPrefs] = useState<DanmakuPrefs>(() => loadDanmakuPrefs());
  const canUsePrewarm = !sensitiveMedia && !password && !sidecarXmlUrl && path.startsWith("/");
  const initialPrewarm = useMemo(
    () => (canUsePrewarm && prefs.enabled ? peekPrewarmedDanmaku(path) : null),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const [rawComments, setRawComments] = useState<DanmakuComment[]>(() => initialPrewarm?.comments ?? []);
  const [matched, setMatched] = useState<DanmakuMatch | null>(() => initialPrewarm?.matched ?? null);
  const [horrorMode, setHorrorMode] = useState(() => !!initialPrewarm?.horror_mode);
  const [allHighEnergy, setAllHighEnergy] = useState<HighEnergyMarker[]>(() =>
    Array.isArray(initialPrewarm?.high_energy) ? initialPrewarm!.high_energy : [],
  );
  const [segments, setSegments] = useState<import("../../../api/segments").MediaSegments | null>(
    () => initialPrewarm?.segments ?? null,
  );
  const [loading, setLoading] = useState(false);
  const [delay, setDelay] = useState<number>(() => loadDanmakuDelay(path));
  const [duration, setDuration] = useState(0);
  const durationRef = useRef(0);
  const matchedPathRef = useRef(initialPrewarm ? path : "");
  const pathRef = useRef(path);
  pathRef.current = path;

  const updateDuration = useCallback((dur: number) => {
    if (Number.isFinite(dur) && dur > 0) {
      durationRef.current = dur;
    }
    setDuration(dur);
  }, []);

  useEffect(() => {
    const cached = canUsePrewarm && prefs.enabled ? peekPrewarmedDanmaku(path) : null;
    if (cached && cached.enabled && !cached.private) {
      matchedPathRef.current = path;
      setRawComments(cached.comments ?? []);
      setMatched(cached.matched ?? null);
      setHorrorMode(!!cached.horror_mode);
      setAllHighEnergy(Array.isArray(cached.high_energy) ? cached.high_energy : []);
      setSegments(cached.segments ?? null);
    } else {
      matchedPathRef.current = "";
      setRawComments([]);
      setMatched(null);
      setHorrorMode(false);
      setAllHighEnergy([]);
      setSegments(null);
    }
    setDelay(loadDanmakuDelay(path));
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!prefs.enabled || !cloudReady) {
      setLoading(false);
      return;
    }
    if (matchedPathRef.current === path) {
      setLoading(false);
      return;
    }
    setDelay(loadDanmakuDelay(path));

    const ctrl = new AbortController();
    if (sidecarXmlUrl) {
      matchedPathRef.current = path;
      setLoading(true);
      void fetch(sidecarXmlUrl, { signal: ctrl.signal })
        .then(r => (r.ok ? r.text() : ""))
        .then(xml => {
          if (ctrl.signal.aborted || !xml) return;
          const parsed = parseDanmakuFile(xml, "sidecar.xml");
          setRawComments(parsed);
          setAllHighEnergy(detectClientHighEnergy(parsed));
        })
        .catch(() => {
          if (!ctrl.signal.aborted) matchedPathRef.current = "";
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setLoading(false);
        });
      return () => {
        ctrl.abort();
        if (matchedPathRef.current === path) matchedPathRef.current = "";
      };
    }

    if (!remote) return;
    let completed = false;
    matchedPathRef.current = path;
    setLoading(true);
    const durHint = durationRef.current > 0 ? durationRef.current : undefined;
    const matchPromise = canUsePrewarm
      ? loadOrPrewarmDanmaku(path, "", ctrl.signal, durHint)
      : remote.match(ctrl.signal, durHint);
    void matchPromise
      .then(res => {
        if (ctrl.signal.aborted || !res.enabled || res.private) return;
        completed = true;
        const loaded = res.comments ?? [];
        setRawComments(loaded);
        setMatched(res.matched ?? null);
        setHorrorMode(!!res.horror_mode);
        // Trust server-evaluated high_energy directly (even when empty on non-horror titles)
        // so loose client-side keyword fallback never manufactures false jumpscares.
        setAllHighEnergy(Array.isArray(res.high_energy) ? res.high_energy : []);
        if (res.segments) setSegments(res.segments);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) matchedPathRef.current = "";
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => {
      ctrl.abort();
      if (!completed && matchedPathRef.current === path) matchedPathRef.current = "";
    };
  }, [path, remote, sidecarXmlUrl, cloudReady, prefs.enabled]);

  const shiftedHighEnergy = useMemo(
    () => (delay === 0 ? allHighEnergy : allHighEnergy.map(m => ({ ...m, at: Math.max(0, m.at + delay) }))),
    [allHighEnergy, delay],
  );

  const comments = useMemo(() => {
    if (!prefs.enabled || !prefs.danmakuShield || !allHighEnergy.length) {
      return rawComments;
    }
    return [...rawComments, ...buildShieldDanmaku(allHighEnergy)].sort((a, b) => a.t - b.t);
  }, [prefs.enabled, prefs.danmakuShield, allHighEnergy, rawComments]);

  const heatmap = useMemo(
    () => (prefs.enabled ? computeDanmakuHeatmap(rawComments, duration) : null),
    [prefs.enabled, rawComments, duration],
  );

  const visibleHighEnergy = useMemo(
    () => (prefs.highEnergyWarn ? shiftedHighEnergy : []),
    [prefs.highEnergyWarn, shiftedHighEnergy],
  );

  const onPrefs = useCallback((next: DanmakuPrefs) => {
    setPrefs(next);
    saveDanmakuPrefs(next);
  }, []);

  const toggleEnabled = useCallback(() => {
    const next = { ...prefs, enabled: !prefs.enabled };
    onPrefs(next);
    onNotice(next.enabled ? "弹幕已开启" : "弹幕已关闭");
  }, [prefs, onPrefs, onNotice]);

  const onDelay = useCallback(
    (sec: number) => {
      setDelay(rememberTrack ? saveDanmakuDelay(path, sec) : sec);
    },
    [path, rememberTrack],
  );

  const onSearch = useCallback(
    async (q: string) => remote ? (await remote.search(q)).animes : [],
    [remote],
  );

  const onSelectEpisode = useCallback(
    async (key: string | string[]) => {
      if (!remote) return;
      const list = Array.isArray(key) ? key.filter(Boolean) : [key].filter(Boolean);
      if (!list.length) return;
      const reqPath = pathRef.current;
      setLoading(true);
      try {
        const res = await remote.bind(list.length > 1 ? list : list[0]);
        if (pathRef.current !== reqPath) return;
        const loaded = res.comments ?? [];
        setRawComments(loaded);
        setMatched(res.matched ?? null);
        setHorrorMode(!!res.horror_mode);
        setAllHighEnergy(Array.isArray(res.high_energy) ? res.high_energy : []);
        onNotice(
          list.length > 1
            ? `已合并 ${list.length} 个弹幕源（共 ${loaded.length} 条）`
            : `已切换弹幕：${res.matched?.episode_title || res.matched?.anime || "已绑定"}`,
        );
      } catch {
        if (pathRef.current === reqPath) onNotice("切换弹幕源失败");
      } finally {
        if (pathRef.current === reqPath) setLoading(false);
      }
    },
    [remote, onNotice],
  );

  const onImportLocal = useCallback(
    (file: File) => {
      if (file.size > 12 * 1024 * 1024) {
        onNotice("弹幕文件不能超过 12 MB");
        return;
      }
      const reqPath = pathRef.current;
      void file
        .text()
        .then(text => {
          if (pathRef.current !== reqPath) return;
          const parsed = parseDanmakuFile(text, file.name);
          if (!parsed.length) {
            onNotice("未在文件中识别到有效弹幕");
            return;
          }
          setRawComments(parsed);
          setAllHighEnergy(detectClientHighEnergy(parsed));
          setMatched({
            key: "local:" + file.name,
            anime: file.name,
            episode_title: "",
            source: "local",
            count: parsed.length,
          });
          onNotice(`已加载本地弹幕 ${parsed.length} 条`);
        })
        .catch(() => {
          if (pathRef.current === reqPath) onNotice("读取本地弹幕失败");
        });
    },
    [onNotice],
  );

  return {
    enabled: !sensitiveMedia || !!sidecarXmlUrl,
    prefs,
    onPrefs,
    delay,
    onDelay,
    comments,
    rawComments,
    rawCount: rawComments.length,
    matched,
    loading,
    heatmap,
    privateMode: sensitiveMedia,
    horrorMode,
    highEnergy: visibleHighEnergy,
    duckMarkers: shiftedHighEnergy,
    allHighEnergyCount: allHighEnergy.length,
    audioLimiterActive: !sensitiveMedia && prefs.audioLimiter,
    segments,
    onSearch,
    onSelectEpisode,
    onImportLocal,
    toggleEnabled,
    updateDuration,
  };
}
