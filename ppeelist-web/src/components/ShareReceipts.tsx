import { useState } from "react";
import { clearReceipts, receiptText, recentReceipts, type ShareReceipt } from "../lib/shareReceipts";

export function ReceiptDetail({ receipt }: { receipt: ShareReceipt }) {
  const { title, detail } = receiptText(receipt);
  return <div className="min-w-0">
    <p className="text-[14px] font-medium">{title}</p>
    <p className="mt-1 text-[13px] text-muted">{detail}</p>
    <p className="mt-1 break-all text-[12px] text-muted">{receipt.requested} 项 · {receipt.target}</p>
  </div>;
}

export function ShareHistory({ scope, openTarget }: { scope: string; openTarget: (path: string) => void }) {
  const [rows, setRows] = useState(() => recentReceipts(scope));
  return <details className="mt-4 border-t border-line pt-3 text-[13px]" onToggle={event => {
    if (event.currentTarget.open) setRows(recentReceipts(scope));
  }}>
    <summary className="cursor-pointer font-medium">最近的转存回执</summary>
    <p className="mt-2 text-[12px] text-muted">只保存在本浏览器，按当前账号和观影档案显示最近 12 笔。不会保存分享链接或提取码。</p>
    {!rows.length ? <p className="py-3 text-muted">还没有本地回执。</p> : <>
      <ul className="mt-1 divide-y divide-line">{rows.map(row => <li key={row.id} className="py-3">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <time className="text-[12px] text-muted" dateTime={new Date(row.at).toISOString()}>{new Date(row.at).toLocaleString()}</time>
          <button type="button" className="btn btn-ghost h-8 px-2 text-[12px]" onClick={() => openTarget(row.target)}>打开目标目录</button>
        </div>
        <ReceiptDetail receipt={row}/>
      </li>)}</ul>
      <button type="button" className="btn btn-ghost px-2 text-[12px]" onClick={() => {
        if (clearReceipts(scope)) setRows([]);
      }}>清除本地回执</button>
    </>}
  </details>;
}
