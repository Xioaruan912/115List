import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { share115, type ShareSave } from "../api/share115";
import * as fs from "../api/fs";
import { queryClient } from "../lib/query";
import type { FsList, Me, Obj } from "../lib/types";
import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { Share115Dialog } from "./Share115";
import { dirKey } from "../hooks/useDir";

vi.mock("../hooks/useLibraryScope", () => ({ useLibraryScope: () => ({ paths: [] }) }));
const dir = "/目标 目录";
const pasted = "https://115.com/s/synthetic?password=XXZZ";
const root = { code:"synthetic", password:"XXZZ", title:"Private-share-title", count:1,
  items:[{ id:"folder", name:"Private-folder", is_dir:true, size:1 }] };
const children = { ...root, count:2, items:["Private-A", "Private-B"].map(name => ({ id:name+"-id", name, is_dir:false, size:2 })) };
const listing = { content:[{ name:"Private-A", is_dir:false }] as Obj[] } as FsList;
const me = {id:1, username:"alpha", base_path:"/", role:0} as Me;

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({matches:false, addListener:vi.fn(), removeListener:vi.fn(), addEventListener:vi.fn(), removeEventListener:vi.fn()}));
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("unexpected unmocked request"); }));
  useSession.setState({me, status:"ready"});
  useProfiles.setState({userId:1, loaded:true, activeId:"", items:[], activeLocked:false, loadFailed:false, ownerUnlocked:true, switcherOpen:false});
  vi.spyOn(share115,"peek").mockImplementation(async (_link, _path, folder) => folder ? children : root);
  vi.spyOn(fs, "listDir").mockResolvedValue(listing);
});
afterEach(() => { cleanup(); localStorage.clear(); queryClient.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function mount(close = vi.fn()) { return render(<Share115Dialog dir={dir} onClose={close}/>); }
async function submit() {
  fireEvent.change(screen.getByLabelText("分享链接"), { target:{ value:pasted } });
  fireEvent.click(screen.getByRole("button", { name:"读取分享" }));
  fireEvent.click(await screen.findByRole("button", { name:"Private-folder" }));
  fireEvent.click(await screen.findByRole("button", { name:"转存 2 项" }));
}
function stored() { return Object.keys(localStorage).filter(k => k.startsWith("tgvio-web:share115-receipt:")).map(k => localStorage.getItem(k)!); }

it("submits the previewed subfolder, records partial same-name evidence with no extra list, reopens the target from history", async () => {
  const save = vi.spyOn(share115,"save").mockResolvedValue({saved:2, names:children.items.map(i => i.name), made:""});
  const first = mount();
  await submit();
  expect(await screen.findByText(/可见 1\/2 个同名条目/)).toBeDefined();
  expect(save).toHaveBeenCalledWith(pasted, dir, children.items.map(i => i.id), "folder");
  expect(fs.listDir).toHaveBeenCalledTimes(1);
  const rows = stored();
  expect(rows).toHaveLength(1);
  for (const secret of [pasted,"XXZZ","synthetic","Private-"]) expect(rows[0]).not.toContain(secret);
  first.unmount();
  const close = vi.fn(); mount(close);
  fireEvent.click(await screen.findByText("最近的转存回执"));
  expect(await screen.findByText(/可见 1\/2 个同名条目/)).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name:"打开目标目录" }));
  expect(close).toHaveBeenCalledOnce();
  expect(decodeURIComponent(location.pathname)).toBe(dir);
  expect(fs.listDir).toHaveBeenCalledTimes(1);
});

it("writes an unconfirmed receipt before sending and preserves ambiguity on a dropped response, without automatic retry", async () => {
  let reject!: (err:Error) => void;
  const save = vi.spyOn(share115, "save").mockReturnValue(new Promise((_ok,no) => { reject=no; }));
  const first = mount(); await submit();
  expect(JSON.parse(stored()[0]).state).toBe("unconfirmed");
  first.unmount();
  await act(async () => { reject(new TypeError("lost response " + pasted)); });
  mount();
  fireEvent.click(await screen.findByText("最近的转存回执"));
  expect(await screen.findByText("提交结果未确认")).toBeDefined();
  expect(save).toHaveBeenCalledOnce(); expect(fs.listDir).not.toHaveBeenCalled();
  expect(stored()[0]).not.toContain(pasted);
});

it("does not interpret a server-created wrapper as verified contents or persist the wrapper name", async () => {
  vi.spyOn(share115, "save").mockResolvedValue({ saved:2, names:["Private-wrapper"], made:"Private-wrapper" });
  mount(); await submit();
  expect(await screen.findByText(/文件夹里的内容尚未核实/)).toBeDefined();
  expect(stored()[0]).not.toContain("Private-wrapper");
});

it("does not refresh as another profile after an in-flight save or reveal the owner's prior receipt", async () => {
  let accept!: (v:ShareSave) => void;
  vi.spyOn(share115, "save").mockReturnValue(new Promise(ok => { accept=ok; }));
  const close = vi.fn(), first = mount(close); await submit();
  await act(async () => {
    useProfiles.setState({activeId:"child", items:[{ id:"child",name:"child",color:"sky",icon:"star",created_at:1}]});
    accept({saved:2,names:children.items.map(i => i.name)});
  });
  expect(close).toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  first.unmount(); mount();
  fireEvent.click(screen.getByText("最近的转存回执"));
  expect(await screen.findByText("还没有本地回执。")).toBeDefined();
  expect(fs.listDir).not.toHaveBeenCalled();
  expect(JSON.parse(stored()[0]).state).toBe("accepted");
});

it("ignores a late listing across an account switch and leaves only acceptance in the owner's receipt", async () => {
  let deliver!: (v:FsList) => void;
  vi.mocked(fs.listDir).mockReturnValue(new Promise(ok => { deliver=ok; }));
  vi.spyOn(share115,"save").mockResolvedValue({saved:2,names:children.items.map(i => i.name)});
  const first = mount(); await submit();
  await waitFor(() => expect(fs.listDir).toHaveBeenCalledOnce());
  await act(async () => {
    useSession.setState({me:{...me,id:2,username:"bravo"}});
    useProfiles.setState({userId:2});
    deliver(listing);
  });
  expect(JSON.parse(stored()[0]).visible).toBeNull();
  expect(queryClient.getQueryData(dirKey(dir))).toBeUndefined();
  first.unmount(); mount();
  fireEvent.click(screen.getByText("最近的转存回执"));
  expect(await screen.findByText("还没有本地回执。")).toBeDefined();
});
