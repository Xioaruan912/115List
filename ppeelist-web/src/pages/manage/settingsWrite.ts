import type { QueryClient } from "@tanstack/react-query";

// Account and profile changes clear the query cache. A replacement query may
// have the same key but must never receive the previous session's response.
export function settingsWriter(client: QueryClient, name: string) {
  const queryKey = [name];
  const cache = client.getQueryCache();
  const original = cache.find({ queryKey, exact: true });
  return (value: unknown): boolean => {
    if (!original || cache.find({ queryKey, exact: true }) !== original) return false;
    void client.cancelQueries({ queryKey, exact: true });
    client.setQueryData(queryKey, value);
    return true;
  };
}
