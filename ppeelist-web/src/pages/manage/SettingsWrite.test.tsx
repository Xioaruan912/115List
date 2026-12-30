import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, act } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import PosterSettings from "./PosterSettings";
import AdultSettings from "./AdultSettings";
import { posterAdmin } from "../../api/posters";
import { adultAdmin } from "../../api/adult";
import { shortsAdmin } from "../../api/shorts";
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
vi.mock("../../components/Dialogs", () => ({ FolderPicker: () => null }));
vi.mock("../../components/LibraryStrmSheet", () => ({ LibraryStrmSheet: () => null }));
it.each([[true], [false]])("prevents a late mutation writing into a reset cache (poster=%s)", async (poster) => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 120000 } } });
  const key = [poster ? "poster-settings" : "adult-admin"];
  const fixture = (who: string) => ({
    config: { enabled: true, paths: ["/" + who] },
    stats: { pending: 0, total: 0, actors: 0, images: 0, matched: 0, manual: 0, none: 0 },
  });
  client.setQueryData(key, fixture("a"));
  vi.spyOn(shortsAdmin, "get").mockResolvedValue({ config: { paths: [] }, stats: { total: 0, scanning: false, scanned_dirs: 0, total_dirs: 0 } });
  let release!: (value: unknown) => void;
  const waiting = new Promise<unknown>((resolve) => {
    release = resolve;
  });
  const save = poster
    ? vi.spyOn(posterAdmin, "save").mockReturnValue(waiting as ReturnType<typeof posterAdmin.save>)
    : vi.spyOn(adultAdmin, "save").mockReturnValue(waiting as ReturnType<typeof adultAdmin.save>);
  const view = render(
    <QueryClientProvider client={client}>{poster ? <PosterSettings /> : <AdultSettings />}</QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("switch", { name: poster ? "启用影视库" : "启用扩展库" }));
  expect(save).toHaveBeenCalledOnce();
  view.unmount();
  client.clear();
  client.setQueryData(key, fixture("b"));
  await act(async () => {
    release(fixture("a"));
  });
  expect(client.getQueryData(key)).toEqual(fixture("b"));
});
