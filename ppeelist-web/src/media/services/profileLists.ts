import type { QueryClient } from "@tanstack/react-query";
import { useProfiles } from "../../stores/profiles";
import { useSession } from "../../stores/session";

type ListName = "watchlist" | "library-lists";

export function profileListKey(name: ListName, user: number | undefined, profile: string) {
  return [name, user, profile] as const;
}

export function useProfileListKey(name: ListName) {
  const user = useSession(state => state.me?.id);
  const profile = useProfiles(state => state.activeId);
  return profileListKey(name, user, profile);
}

// Capture the actual query before awaiting the mutation. Switching A → B → A
// clears the cache and creates a different query even when the key is identical.
export function beginListWrite(client: QueryClient, key: ReturnType<typeof profileListKey>) {
  const lookup = () => client.getQueryCache().find({ queryKey: key, exact: true });
  const target = lookup();
  return (data: unknown): boolean => {
    if (!target || target !== lookup() || key[1] !== useSession.getState().me?.id ||
        key[2] !== useProfiles.getState().activeId) return false;
    client.setQueryData(key, data);
    return true;
  };
}
