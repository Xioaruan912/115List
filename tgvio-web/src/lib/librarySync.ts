import type { QueryClient } from "@tanstack/react-query";

const families = new Set([
  "library", "library-duplicates", "library-consolidate", "library-news",
  "cinema-detail-series", "cinema-detail-list", "series",
]);

export function syncLibrary(client: QueryClient) {
  return client.invalidateQueries({
    predicate: ({ queryKey }) => families.has(String(queryKey[0])),
  });
}
