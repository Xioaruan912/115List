import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { uploadRefresh } from "./uploadRefresh";

it("refreshes each visible upload destination once and marks the others stale", async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const fetch = vi.fn(async () => ({content: []}));
  const opts = (path: string) => ({ queryKey: ["list",path], queryFn: fetch, staleTime: 20_000 });
  for (const path of ["/a","/b","/c"]) client.setQueryData(opts(path).queryKey, { content: [] });
  const subs = ["/a","/b"].map(p => new QueryObserver(client, opts(p)).subscribe(() => {}));
  try {
    const refresh = uploadRefresh(client);
    for (const path of ["/a","/a","/b","/c"]) refresh(path);
    await vi.advanceTimersByTimeAsync(620);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(client.getQueryState(["list","/c"])?.isInvalidated).toBe(true);
  } finally {
    subs.forEach(fn => fn());
    client.clear();
    vi.useRealTimers();
  }
});
