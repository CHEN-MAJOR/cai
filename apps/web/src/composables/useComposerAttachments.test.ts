import type { AttachmentSummary } from "@cai/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deleteAttachment, uploadAttachment } from "../services/api";
import { useComposerAttachments } from "./useComposerAttachments";

vi.mock("../services/api", () => ({
  uploadAttachment: vi.fn(),
  deleteAttachment: vi.fn()
}));

function attachment(id: string, name: string, mimeType: string): AttachmentSummary {
  return {
    id,
    name,
    mimeType,
    size: 100,
    status: "READY",
    createdAt: new Date().toISOString()
  };
}

function fileOf(name: string, type: string, size = 100) {
  const file = new File(["x"], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

describe("useComposerAttachments", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(uploadAttachment).mockReset();
    vi.mocked(deleteAttachment).mockReset();
    vi.spyOn(window, "alert").mockImplementation(() => undefined);
  });

  it("uploads a selected image and clears the input", async () => {
    const uploaded = attachment("a1", "a.png", "image/png");
    vi.mocked(uploadAttachment).mockResolvedValue(uploaded);
    const composer = useComposerAttachments(() => false);
    const input = { files: [fileOf("a.png", "image/png")], value: "selected" };

    await composer.attachFile({ target: input } as unknown as Event);

    expect(uploadAttachment).toHaveBeenCalledOnce();
    expect(composer.attachments.value).toEqual([uploaded]);
    expect(input.value).toBe("");
  });

  it("rejects images larger than 8 MB", async () => {
    const composer = useComposerAttachments(() => false);

    await composer.attachFile({
      target: { files: [fileOf("big.png", "image/png", 9 * 1024 * 1024)], value: "" }
    } as unknown as Event);

    expect(window.alert).toHaveBeenCalledWith("单张图片最大支持 8 MB。");
    expect(composer.attachments.value).toHaveLength(0);
  });

  it("limits a message to four images", async () => {
    const composer = useComposerAttachments(() => false);
    composer.attachments.value = [1, 2, 3, 4].map((index) => attachment(`a${index}`, `${index}.png`, "image/png"));

    await composer.attachFile({
      target: { files: [fileOf("5.png", "image/png")], value: "" }
    } as unknown as Event);

    expect(window.alert).toHaveBeenCalledWith("一次最多附带 4 张图片。");
    expect(composer.attachments.value).toHaveLength(4);
  });

  it("handles pasted images", async () => {
    const uploaded = attachment("p1", "pasted-image.png", "image/png");
    vi.mocked(uploadAttachment).mockResolvedValue(uploaded);
    const composer = useComposerAttachments(() => false);
    const preventDefault = vi.fn();
    const event = {
      clipboardData: {
        items: [{ kind: "file", type: "image/png", getAsFile: () => fileOf("pasted-image.png", "image/png") }]
      },
      preventDefault
    } as unknown as ClipboardEvent;

    composer.handlePaste(event);

    await vi.waitFor(() => expect(composer.attachments.value).toHaveLength(1));
    expect(preventDefault).toHaveBeenCalledOnce();
  });

  it("rejects unsupported document types and oversized files", async () => {
    const composer = useComposerAttachments(() => false);

    await composer.attachFile({
      target: { files: [fileOf("malware.exe", "application/octet-stream")], value: "" }
    } as unknown as Event);
    expect(window.alert).toHaveBeenCalledWith(
      "支持 PDF、DOCX、XLSX、TXT、Markdown、CSV、JSON、LOG 和 PNG/JPEG/WebP/GIF 图片。"
    );

    await composer.attachFile({
      target: { files: [fileOf("large.pdf", "application/pdf", 11 * 1024 * 1024)], value: "" }
    } as unknown as Event);
    expect(window.alert).toHaveBeenCalledWith("单个文件最大支持 10 MB。");
  });

  it("reports upload failures without adding an attachment", async () => {
    vi.mocked(uploadAttachment).mockRejectedValue(new Error("上传失败"));
    const composer = useComposerAttachments(() => false);

    await composer.attachFile({
      target: { files: [fileOf("a.pdf", "application/pdf")], value: "" }
    } as unknown as Event);

    expect(window.alert).toHaveBeenCalledWith("上传失败");
    expect(composer.attachments.value).toHaveLength(0);
  });

  it("ignores paste while streaming", () => {
    const composer = useComposerAttachments(() => true);
    const preventDefault = vi.fn();
    const event = {
      clipboardData: { items: [] },
      preventDefault
    } as unknown as ClipboardEvent;

    composer.handlePaste(event);

    expect(preventDefault).not.toHaveBeenCalled();
  });

  it("removes an uploaded attachment", async () => {
    const uploaded = attachment("r1", "remove.png", "image/png");
    vi.mocked(deleteAttachment).mockResolvedValue();
    const composer = useComposerAttachments(() => false);
    composer.attachments.value = [uploaded];

    await composer.removeAttachment(uploaded);

    expect(deleteAttachment).toHaveBeenCalledWith("r1");
    expect(composer.attachments.value).toHaveLength(0);
  });
});
