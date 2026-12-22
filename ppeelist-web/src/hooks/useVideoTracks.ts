import { useMemo, useEffect, useState } from "react";
import { cloudTracks, videoStreams, type CloudSubtitle, type CloudVideo, type EmbeddedSubStream } from "../api/fs";
import type { SubtitleTrack } from "../lib/subtitles";
import { apiBase } from "../lib/config";
export function useVideoTracks(
  cloudInfo: CloudVideo | null | undefined,
  subtitles?: { tracks: SubtitleTrack[]; urlOf: (name: string) => string },
) {
  const [extraSubs, setExtraSubs] = useState<{ ticket: string; subs: CloudSubtitle[] }>();
  const ticketId = cloudInfo?.ticket;
  const cloudSubs = cloudInfo?.subtitles ?? (extraSubs?.ticket === ticketId ? extraSubs?.subs : undefined);
  useEffect(() => {
    if (!ticketId || cloudInfo?.subtitles) return;
    const ctrl = new AbortController();
    void cloudTracks(ticketId, ctrl.signal)
      .then((res) => {
        if (!ctrl.signal.aborted) setExtraSubs({ ticket: ticketId, subs: res.subtitles ?? [] });
      })
      .catch(() => undefined);
    return () => ctrl.abort();
  }, [ticketId, cloudInfo?.subtitles]);
  const sidecarTracks = subtitles?.tracks ?? [];
  const [embeddedStreams, setEmbeddedStreams] = useState<EmbeddedSubStream[]>([]);
  useEffect(() => {
    setEmbeddedStreams([]);
    if (!cloudInfo?.ticket || sidecarTracks.length > 0) return;
    const ctrl = new AbortController();
    void videoStreams(cloudInfo.ticket, ctrl.signal)
      .then((res) => {
        if (!ctrl.signal.aborted) setEmbeddedStreams(res.streams ?? []);
      })
      .catch(() => undefined);
    return () => ctrl.abort();
  }, [cloudInfo?.ticket, sidecarTracks.length]);

  return useMemo(() => {
    const urls = new Map<string, string>();
    const list: SubtitleTrack[] = [...sidecarTracks];
    if (subtitles) {
      for (const t of sidecarTracks) urls.set(t.name, subtitles.urlOf(t.name));
    }
    if (cloudInfo?.ticket && cloudSubs?.length) {
      for (const cs of cloudSubs) {
        const key = `__cloud__:${cs.id}`;
        list.push({ name: key, format: cs.format, label: `云端 · ${cs.title}`, rank: 2 });
        urls.set(
          key,
          `${apiBase}/ppeelist/hls/${encodeURIComponent(cloudInfo.ticket)}/sub/${encodeURIComponent(cs.id)}`,
        );
      }
    }
    let hint: { label: string } | null = null;
    if (cloudInfo?.ticket && embeddedStreams.length > 0) {
      for (const es of embeddedStreams) {
        if (es.extractable && es.format) {
          const key = `__embed__:${es.index}`;
          list.push({ name: key, format: es.format, label: `内封 · ${es.label}`, rank: 3 });
          urls.set(
            key,
            `${apiBase}/ppeelist/hls/${encodeURIComponent(cloudInfo.ticket)}/embed-sub/${es.index}?fmt=${encodeURIComponent(es.format)}`,
          );
        } else if (!hint) {
          hint = { label: es.label };
        }
      }
    }
    return {
      tracks: list,
      urlOfTrack: (name: string) => urls.get(name) ?? "",
      embeddedHint: list.length === 0 ? hint : null,
    };
  }, [sidecarTracks, subtitles, cloudInfo?.ticket, cloudSubs, embeddedStreams]);
}
