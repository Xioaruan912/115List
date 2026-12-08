import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { shorts } from "../api/shorts";
import { useToasts } from "../stores/toast";
import { ShortsSection } from "./ShortsSection";

const clips = ["A", "B"].map(name => ({key:"/demo/"+name, path:"/demo/"+name, dir:"/demo", name}));
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({matches:false, addListener:vi.fn(),removeListener:vi.fn(), addEventListener:vi.fn(),removeEventListener:vi.fn()}));
  vi.stubGlobal("IntersectionObserver", class {observe(){} disconnect(){}});
  vi.spyOn(shorts,"list").mockResolvedValue({items:clips, paths:[], tags:[], dates:[], scanning:false, scanned_dirs:0,total_dirs:0});
  vi.spyOn(shorts,"duplicates").mockResolvedValue({groups:[clips]});
  vi.spyOn(shorts,"play").mockResolvedValue({dir:"/demo",name:"A"});
  useToasts.setState({toasts:[]});
});
afterEach(() => {cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
function openLibrary() {
  const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
  render(<QueryClientProvider client={client}><ShortsSection/></QueryClientProvider>);
}
it("previews duplicates without offering any deletion", async () => {
  openLibrary();
  fireEvent.click(await screen.findByRole("button",{name:"管理"}));
  fireEvent.click(await screen.findByText(/重复视频/));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText("/demo/B")).toBeDefined();
  expect(within(dialog).queryByRole("button",{name:/删除|去重/})).toBeNull();
});
it("requires explicit confirmation and keeps the failed selection", async () => {
  const batch = vi.spyOn(shorts,"batch").mockResolvedValue({done:1,failed:1,unprocessed:0,deleted_keys:["/demo/A"]});
  openLibrary();
  await screen.findByText("A");
  fireEvent.click(screen.getByRole("button",{name:"管理"}));
  fireEvent.click(await screen.findByText("多选批量操作"));
  fireEvent.click(screen.getByRole("button",{name:"全选当前"}));
  fireEvent.click(screen.getByRole("button",{name:"删除"}));
  expect(batch).not.toHaveBeenCalled();
  let dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button",{name:"取消"}));
  expect(batch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:"删除"}));
  dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button",{name:/确认删除/}));
  await waitFor(()=>expect(screen.getByText("已选 1 项")).toBeDefined());
  expect(batch).toHaveBeenCalledTimes(1);
  expect(batch.mock.calls[0][0].sort()).toEqual(["/demo/A","/demo/B"]);
  expect(useToasts.getState().toasts.at(-1)?.tone).toBe("error");
  expect(useToasts.getState().toasts.at(-1)?.detail).toContain("失败 1");
});
