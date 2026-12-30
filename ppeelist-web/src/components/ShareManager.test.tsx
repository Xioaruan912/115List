import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { shares, type Share } from "../api/share";
import * as links from "../lib/links";
import { SharesDialog } from "./Share";

const fixture = (remark: string, values: Partial<Share>): Share =>
  ({ id: remark, files: ["/fixture-note"], remark, pwd: "", disabled: false, expires: null, accessed: 0, max_accessed: 5, ...values } as Share);
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("keeps independent remaining and status labels; never copies exhausted, expired or disabled links", async () => {
  vi.spyOn(shares, "list").mockResolvedValue({ total: 4, content: [
    fixture("有效样本", { accessed: 1 }), fixture("耗尽样本", { accessed: 5 }),
    fixture("过期样本", { expires: "2001-01-01" }), fixture("停用样本", { disabled: true }),
  ] });
  const copy = vi.spyOn(links, "copyText").mockResolvedValue();
  render(<QueryClientProvider client={new QueryClient()}><SharesDialog onClose={vi.fn()} /></QueryClientProvider>);
  const row = (label: string) => within(screen.getByText(label).closest("li")!);
  expect(await screen.findByText("剩余 4 次")).toBeDefined();
  for (const [name, status] of [["耗尽样本", "次数已用完"], ["过期样本", "已过期"], ["停用样本", "已停用"]]) {
    expect(row(name).getByText(status)).toBeDefined();
    const button = row(name).getByRole<HTMLButtonElement>("button", { name: "复制链接" });
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
  }
  expect(copy).not.toHaveBeenCalled();
  fireEvent.click(row("有效样本").getByRole("button", { name: "复制链接" }));
  expect(copy).toHaveBeenCalledTimes(1);
});
it("prevents copy after successful disable even if the follow-up list fails",async()=>{
 const row=fixture("stale",{})
 const set=vi.spyOn(shares,'setEnabled').mockResolvedValue(null);
 const read=vi.spyOn(shares,'list').mockResolvedValueOnce({total:1,content:[row]}).mockRejectedValue(new Error("network"));
 const copy=vi.spyOn(links,"copyText").mockResolvedValue();
 const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
 render(<QueryClientProvider client={client}><SharesDialog onClose={vi.fn()} /></QueryClientProvider>);
 const sw=await screen.findByRole<HTMLButtonElement>("switch");
 fireEvent.click(sw);
 await vi.waitFor(()=>{ expect(set).toHaveBeenCalledWith("stale",false);expect(read).toHaveBeenCalledTimes(2);expect(sw.disabled).toBe(false);});
 const btn=screen.getByRole<HTMLButtonElement>("button",{name:"复制链接"});
 fireEvent.click(btn);
 expect(copy).not.toHaveBeenCalled();
});
