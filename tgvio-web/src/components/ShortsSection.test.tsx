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
  return render(<QueryClientProvider client={client}><ShortsSection/></QueryClientProvider>);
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

it("does not request any playback before opening a clip in saver mode", async () => {
  localStorage.setItem("tgvio-web:shorts-data-saver", "1");
  try {
    const play = vi.spyOn(shorts, "play").mockResolvedValue({dir:"/fixture",name:"sample"});
    openLibrary();
    await screen.findByText("A");
    await new Promise(r=>setTimeout(r,380));
    expect(play).not.toHaveBeenCalled();
  } finally {localStorage.removeItem("tgvio-web:shorts-data-saver");}
});

it("keeps a keyboard seek on immediate close without waiting for timeupdate, then forgets on unmount", async () => {
  vi.spyOn(shorts,"play").mockResolvedValue({dir:"/demo",name:"A",origin_url:"/synthetic-resume"});
  vi.spyOn(HTMLMediaElement.prototype,"load").mockImplementation(()=>{});
  vi.spyOn(HTMLMediaElement.prototype,"pause").mockImplementation(()=>{});
  vi.spyOn(HTMLMediaElement.prototype,"play").mockResolvedValue(undefined);
  const mounted=openLibrary();
  await screen.findByText("A");
  fireEvent.click(await screen.findByRole("button",{name:"顺序播"}));
  const video=document.querySelector("video")!;
  await waitFor(()=>expect(video.src).toContain("/synthetic-resume"));
  Object.defineProperty(video,"duration",{configurable:true,value:20});
  fireEvent.loadedMetadata(video);
  video.currentTime=4;
  fireEvent.timeUpdate(video);
  const slider=screen.getByRole("slider",{name:"播放进度"});
  fireEvent.keyDown(slider,{key:"ArrowRight"});
  expect(video.currentTime).toBe(9);
  fireEvent.click(screen.getByRole("button",{name:"关闭"}));
  fireEvent.click(await screen.findByRole("button",{name:"继续本次播放"}));
  const second=document.querySelector("video")!;
  Object.defineProperty(second,"duration",{configurable:true,value:20});
  await waitFor(()=>expect(second.src).toContain("/synthetic-resume"));
  fireEvent.loadedMetadata(second);
  expect(second.currentTime).toBe(9);
  expect(Object.keys(localStorage).some(key => (localStorage.getItem(key) ?? "").includes("/demo/A"))).toBe(false);
  mounted.unmount();
  openLibrary();
  await screen.findByText("A");
  expect(screen.queryByRole("button",{name:"继续本次播放"})).toBeNull();
});
