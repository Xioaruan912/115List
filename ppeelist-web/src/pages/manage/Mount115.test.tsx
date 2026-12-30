import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, act } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Mount115Sheet } from "./Mount115";
import { mount115 } from "../../api/mount115";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("does not mount a folder selected from a disappeared source on another account", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["115-sources"], [{ id: 1, mount_path: "/A", status: "work", root: "0" }]);
  const folders = vi
    .spyOn(mount115, "folders")
    .mockImplementation(async (source, id) => ({
      sources: [],
      folders: source === 1 && id === "0" ? [{ id: "123", name: "Folder_A", parent: "0" }] : [],
    }));
  const submit = vi.spyOn(mount115, "mount").mockResolvedValue({ id: 2, mount_path: "/B" });
  render(
    <QueryClientProvider client={client}>
      <Mount115Sheet onClose={vi.fn()} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByText("Folder_A"));
  expect(await screen.findByDisplayValue("/115/Folder_A")).toBeDefined();
  act(() => {
    client.setQueryData(["115-sources"], [{ id: 2, mount_path: "/B", status: "work", root: "0" }]);
  });
  await waitFor(() => expect(folders).toHaveBeenCalledWith(2, "0"));
  fireEvent.click(screen.getByText("确认挂载"));
  expect(submit).not.toHaveBeenCalled();
});
