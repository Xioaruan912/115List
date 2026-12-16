import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { adultImageSrc } from "../../api/adult";
import { posters, type Poster } from "../../api/posters";
import { isFilm } from "../../lib/kind";
import type { Obj } from "../../lib/types";
import { useSession } from "../../stores/session";
import { isGuest } from "../../lib/perm";

/**
 * TMDB posters for the folders and videos of a directory, by name. The server
 * answers from its store at once and looks unknown names up in the background,
 * so while some are pending this asks again every few seconds (a minute at most).
 * No drive request is involved.
 */
export function useMediaPosters(dir: string, items: Obj[]): { items: Record<string, Poster>; blur: boolean } {
  const me = useSession(state => state.me);
  const entries = useMemo(
    () => items.filter(item => item.is_dir || isFilm(item)).map(item => ({ name: item.name, is_dir: item.is_dir, size: item.size })),
    [items],
  );
  const names = useMemo(() => entries.map(item => item.name), [entries]);
  const query = useQuery({
    queryKey: ["posters", dir, names.length, digest(names)],
    queryFn: () => posters.lookup(dir, entries, { fullListing: true }),
    enabled: names.length > 0 && !!me && !isGuest(me),
    staleTime: 5 * 60_000,
    retry: false,
    refetchInterval: q => {
      const data = q.state.data;
      return data && data.pending > 0 && q.state.dataUpdateCount < 20 ? 3000 : false;
    },
  });
  const resolved = useMemo(() => {
    const raw = query.data?.items;
    if (!raw) return EMPTY;
    let changed = false;
    const out: Record<string, Poster> = {};
    for (const [k, p] of Object.entries(raw)) {
      if (p.poster && p.poster.startsWith("/api/ppeelist/adult/")) {
        out[k] = { ...p, poster: adultImageSrc(p.poster) };
        changed = true;
      } else {
        out[k] = p;
      }
    }
    return changed ? out : raw;
  }, [query.data?.items]);
  return { items: resolved, blur: !!query.data?.blur };
}

const EMPTY: Record<string, Poster> = {};

/** A short fingerprint of every name, so a rename anywhere in the folder asks again. */
function digest(names: string[]): number {
  let h = 2166136261;
  for (const name of names) for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  return h >>> 0;
}
