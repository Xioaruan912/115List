import type { QueryClient, QueryFunctionContext } from "@tanstack/react-query";
import { library, type LibrarySnapshot } from "../api/posters";

// The palette and library share a query keyed by account and profile. Always
// use that exact query's last successful snapshot, never a global catalogue.
export function libraryQuery({ client, queryKey, signal }: QueryFunctionContext) {
  return library(signal, client.getQueryData<LibrarySnapshot>(queryKey));
}

const families = new Set([
  "library", "library-duplicates", "library-consolidate", "library-news",
  "cinema-detail-series", "cinema-detail-list", "series",
]);

export function syncLibrary(client: QueryClient) {
  return client.invalidateQueries({
    predicate: ({ queryKey }) => families.has(String(queryKey[0])),
  });
}
