import { ArrowsClockwiseIcon, CheckCircleIcon, DownloadSimpleIcon, FolderSimpleIcon, TelevisionSimpleIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { libraryExtra } from "../api/libraryExtra";
import { toast } from "../stores/toast";
import { Sheet } from "./Sheet";

export function LibraryStrmSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const client = useQueryClient();
  const statusQuery = useQuery({
    queryKey: ["library-strm-status"],
    queryFn: libraryExtra.strmStatus,
    enabled: open,
    staleTime: 30_000,
    retry: false,
  });
  const [localDir, setLocalDir] = useState("");
  const [withNfo, setWithNfo] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [zipping, setZipping] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);

  const st = statusQuery.data;
  useEffect(() => {
    if (st && !localDir) {
      setLocalDir(st.last_dir || st.default_dir || "");
    }
  }, [st, localDir]);
  useEffect(() => {
    if (!open) setConfirmRotate(false);
  }, [open]);

  const handleExportLocal = async (): Promise<void> => {
    setExporting(true);
    try {
      const res = await libraryExtra.strmExport(localDir.trim(), withNfo);
      toast.success("STRM 媒体库已导出", `${res.titles} 部影视，共生成 ${res.files} 个文件`);
      void client.invalidateQueries({ queryKey: ["library-strm-status"] });
    } catch (e) {
      toast.error("导出失败", e);
    } finally {
      setExporting(false);
    }
  };

  const handleDownloadZip = async (): Promise<void> => {
    setZipping(true);
    try {
      await libraryExtra.strmZipDownload(withNfo);
      toast.success("已开始下载 STRM 压缩包");
    } catch (e) {
      toast.error("打包下载失败", e);
    } finally {
      setZipping(false);
    }
  };

  const handleRotate = async (): Promise<void> => {
    setRotating(true);
    try {
      await libraryExtra.strmRotate();
      toast.success("访问令牌已重置", "此前导出的所有 STRM 链接均已失效");
      setConfirmRotate(false);
    } catch (e) {
      toast.error("重置失败", e);
    } finally {
      setRotating(false);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} width={560} title="STRM 媒体库导出">
      <div className="space-y-5">
        <div className="rounded-[14px] bg-surface p-4 hairline">
          <div className="flex items-start gap-3">
            <TelevisionSimpleIcon size={20} className="mt-0.5 shrink-0 text-accent-text" />
            <div className="min-w-0 space-y-1">
              <p className="text-[14px] font-medium text-ink">零网盘风控快速刮削</p>
              <p className="text-[13px] leading-relaxed text-muted">
                基于本地已缓存的海报库与目录索引直接生成标准目录树，不触发任何 115 目录遍历。适合 Infuse、VidHub、Emby 或 Jellyfin 挂载播放原盘 4K HDR。
              </p>
            </div>
          </div>
        </div>

        <label className="flex cursor-pointer items-center justify-between gap-4 rounded-[14px] bg-surface p-3.5 hairline">
          <div>
            <p className="text-[14px] font-medium text-ink">同时生成 NFO 元数据</p>
            <p className="text-[12.5px] text-muted">包含 TMDB 编号、中文简介、评分与题材，媒体中心可直接识别</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={withNfo}
            aria-label="同时生成 NFO 元数据"
            className="switch"
            onClick={() => setWithNfo(v => !v)}
          />
        </label>

        <div className="rounded-[14px] bg-surface p-4 hairline">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-[14px] font-medium text-ink">下载到本地压缩包 (.zip)</p>
              <p className="mt-0.5 text-[12.5px] text-muted">解压后即可直接拖入 Infuse 或本地播放器文件夹（内含 30 天签名播放地址）</p>
            </div>
            <button type="button" disabled={zipping} className="btn btn-primary h-10 shrink-0 px-4 text-[13.5px]" onClick={() => void handleDownloadZip()}>
              <DownloadSimpleIcon size={16} />{zipping ? "打包中…" : "下载 ZIP"}
            </button>
          </div>
        </div>

        {st?.is_admin && (
          <div className="space-y-3 rounded-[14px] bg-surface p-4 hairline">
            <div className="flex items-center gap-2 text-[14px] font-medium text-ink">
              <FolderSimpleIcon size={17} className="text-accent-text" />
              <span>导出到服务器本地目录（Emby / Jellyfin 直挂）</span>
            </div>
            <input
              type="text"
              className="field font-mono text-[12.5px]"
              value={localDir}
              onChange={e => setLocalDir(e.target.value)}
              placeholder={st.default_dir || "/opt/openlist/data/tgvio/strm_library"}
              aria-label="服务器导出目录"
            />
            {st.last_at ? (
              <p className="flex items-center gap-1.5 text-[12.5px] text-muted tabular">
                <CheckCircleIcon size={14} weight="fill" className="text-accent-text" />
                上次已导出 {st.last_exported ?? 0} 部到 <span className="truncate font-mono">{st.last_dir}</span>
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {confirmRotate ? (
                <div className="flex items-center gap-2">
                  <button type="button" disabled={rotating} className="btn btn-danger h-9 px-3 text-[12.5px]" onClick={() => void handleRotate()}>
                    {rotating ? "重置中…" : "确认重置链接密钥"}
                  </button>
                  <button type="button" className="btn btn-ghost h-9 px-2.5 text-[12.5px]" onClick={() => setConfirmRotate(false)}>取消</button>
                </div>
              ) : (
                <button type="button" className="btn btn-ghost h-9 px-2.5 text-[12.5px] text-muted" onClick={() => setConfirmRotate(true)}>
                  <ArrowsClockwiseIcon size={14} />重置播放密钥
                </button>
              )}
              <button type="button" disabled={exporting} className="btn btn-line h-10 px-4 text-[13.5px]" onClick={() => void handleExportLocal()}>
                {exporting ? "导出中…" : "写入服务器目录"}
              </button>
            </div>
          </div>
        )}
      </div>
    </Sheet>
  );
}
