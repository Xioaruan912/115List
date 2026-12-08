import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tmdbRename } from "../api/rename";
import * as actions from "../lib/actions";
import { useToasts } from "../stores/toast";
import { TmdbRename } from "./TmdbRename";

const targets = [{ path: "/demo", only: ["Thumbs.db", "title.mkv"] }];
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.spyOn(tmdbRename, "plan").mockResolvedValue({ subject: null, items: [
    { kind: "junk", old: "Thumbs.db", action: "delete" },
    { kind: "video", old: "title.mkv", new: "Show.mkv", matched_by: "file" },
  ] });
  vi.spyOn(tmdbRename, "finish").mockResolvedValue(undefined);
  vi.spyOn(actions, "reload").mockResolvedValue(undefined);
  useToasts.setState({ toasts: [] });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([false, true])("starts with delete off and reflects server undoability (%s)", async undoable => {
  const apply = vi.spyOn(tmdbRename, "apply").mockResolvedValue({ results: [{ old: "title.mkv", new: "Show.mkv", undoable }], path: "/demo" });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><TmdbRename targets={targets} onClose={() => {}} /></QueryClientProvider>);
  const deletion = await screen.findByRole("button", { name: /删除（整理撤销无法恢复）/ });
  expect(deletion.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "整理 1 项" }));
  await waitFor(() => expect(useToasts.getState().toasts.length).toBe(1));
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply.mock.calls[0][2]).toEqual([{ old: "title.mkv", new: "Show.mkv", into: undefined }]);
  expect(Boolean(useToasts.getState().toasts[0].action)).toBe(undoable);
});
