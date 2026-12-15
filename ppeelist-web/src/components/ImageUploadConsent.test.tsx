import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AdultResourceSheet } from "./AdultSheets";
import { adult } from "../api/adult";

vi.mock("../api/adult", () => ({ adult:{
  reverseSearch:vi.fn(), searchResources:async()=>({items:[]}), discover:async()=>({items:[]}),
}}));
vi.mock("./Sheet", () => ({ Sheet:({children}:{children:React.ReactNode})=><section>{children}</section> }));

beforeEach(()=>{
  vi.mocked(adult.reverseSearch).mockReset().mockResolvedValue({candidates:[]});
  URL.createObjectURL=vi.fn(()=>"blob:local-preview"); URL.revokeObjectURL=vi.fn();
});
afterEach(cleanup);
it("selecting or pasting a file only previews it; cancel sends nothing; confirm sends that file once", async ()=>{
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
  const {container}=render(<QueryClientProvider client={client}><AdultResourceSheet defaultDir="" initialQuery="test" onClose={()=>{}}/></QueryClientProvider>);
  const file=new File(["synthetic"],"sample.png",{type:"image/png"});
  const fileInput=container.querySelector("input[type=file]") as HTMLInputElement;
  fireEvent.change(fileInput,{target:{files:[file]}});
  expect(adult.reverseSearch).not.toHaveBeenCalled();
  expect(screen.getByText(/AVScan/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button",{name:"取消发送"}));
  expect(adult.reverseSearch).not.toHaveBeenCalled();
  expect(screen.queryByRole("button",{name:"同意并发送此图"})).toBeNull();
  fireEvent.paste(screen.getByRole("textbox"), {clipboardData:{items:[{type:"image/png",getAsFile:()=>file}]}});
  expect(adult.reverseSearch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:"同意并发送此图"}));
  await waitFor(()=>expect(adult.reverseSearch).toHaveBeenCalledTimes(1));
  expect(vi.mocked(adult.reverseSearch).mock.calls[0][0]).toBe(file);
});
