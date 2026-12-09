import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { explain } from "./errors";

describe("explain", () => {
  it("turns driver errors into plain words", () => {
    const iso = explain(new ApiError(500, "failed to list archive [/a/大话西游.iso]/: UDF volumes are not supported: UDF volumes are not supported"));
    expect(iso.title).toBe("这个光盘镜像打不开");
    expect(iso.retry).toBe(false);
    expect(explain(new Error("Post \"https://proapi.115.com/app/uploadinfo\": net/http: TLS handshake timeout")).title).toBe("网盘连接不稳定");
    expect(explain(new ApiError(500, "object not found")).title).toBe("找不到这个文件");
    expect(explain(new ApiError(500, "wrong archive password")).title).toBe("压缩包密码不对");
    expect(explain(new ApiError(502, "115 share: 分享已取消")).title).toBe("分享已失效");
    expect(explain(new ApiError(502, "115 share: 访问码错误")).title).toBe("提取码不对");
    expect(explain(new ApiError(502, "115 share: 请先绑定手机号")).title).toBe("115 秒存失败：请先绑定手机号");
    expect(explain(new TypeError("Failed to fetch")).title).toBe("网络断开了");
  });
  it("never echoes the raw message", () => {
    const raw = "something odd happened at /secret/path";
    const result = explain(new ApiError(500, raw));
    expect(result.title + result.hint).not.toContain("/secret/path");
    expect(result.raw).toBe(raw);
  });
});

describe("queued copy write protection", () => {
  it("explains the late collision and that the target was not overwritten", () => {
    expect(explain("file copy stopped: destination already exists; overwrite not permitted"))
      .toMatchObject({ title: "目标已有同名文件，未覆盖", retry: false });
  });

  it("distinguishes an unreadable target from a verified collision", () => {
    expect(explain("file copy stopped: destination could not be verified"))
      .toMatchObject({ title: "未能核对目标，复制已停止", retry: true });
  });
});

it("explains that Local's hidden-file policy prevented a complete directory copy", () => {
  const err = "directory copy stopped; the destination may be partial: failed list source directory [/fixture]: cannot complete directory copy: this Local storage excludes hidden entries";
  expect(explain(err)).toMatchObject({ title: "目录含当前存储隐藏的内容，未能完整复制", retry: false });
});
