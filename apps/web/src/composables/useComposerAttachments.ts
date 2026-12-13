import type { AttachmentSummary } from "@cai/shared";
import { ref } from "vue";
import { deleteAttachment, uploadAttachment } from "../services/api";

const documentExtensions = [".txt", ".md", ".csv", ".json", ".log", ".pdf", ".docx", ".xlsx"];
const imageExtensions = [".png", ".jpg", ".jpeg", ".webp", ".gif"];
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES = 4;

export function isImageAttachment(file: Pick<AttachmentSummary, "mimeType">) {
  return file.mimeType.startsWith("image/");
}

function normalizePastedImage(file: File) {
  if (/\.[a-z0-9]{2,5}$/i.test(file.name)) return file;
  const subtype = file.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
  return new File([file], `pasted-image.${subtype}`, { type: file.type || "image/png" });
}

export function useComposerAttachments(isStreaming: () => boolean) {
  const attachments = ref<AttachmentSummary[]>([]);
  const isUploading = ref(false);
  const uploadProgress = ref(0);

  function clearAttachments() {
    attachments.value = [];
  }

  async function uploadSelectedFile(file: File) {
    const name = file.name.toLowerCase();
    const isImage = file.type.startsWith("image/") || imageExtensions.some((extension) => name.endsWith(extension));

    if (file.size > MAX_FILE_BYTES) {
      window.alert("单个文件最大支持 10 MB。");
      return;
    }
    if (isImage && file.size > MAX_IMAGE_BYTES) {
      window.alert("单张图片最大支持 8 MB。");
      return;
    }
    if (isImage && attachments.value.filter(isImageAttachment).length >= MAX_IMAGES) {
      window.alert("一次最多附带 4 张图片。");
      return;
    }
    if (!isImage && !documentExtensions.some((extension) => name.endsWith(extension))) {
      window.alert("支持 PDF、DOCX、XLSX、TXT、Markdown、CSV、JSON、LOG 和 PNG/JPEG/WebP/GIF 图片。");
      return;
    }

    isUploading.value = true;
    uploadProgress.value = 0;
    try {
      attachments.value.push(await uploadAttachment(file, (value) => (uploadProgress.value = value)));
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "文件上传失败。");
    } finally {
      isUploading.value = false;
    }
  }

  async function attachFile(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      await uploadSelectedFile(file);
    } finally {
      input.value = "";
    }
  }

  function handlePaste(event: ClipboardEvent) {
    if (isStreaming()) return;
    const images = Array.from(event.clipboardData?.items ?? [])
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file));
    if (!images.length) return;
    event.preventDefault();
    void (async () => {
      for (const image of images) {
        await uploadSelectedFile(normalizePastedImage(image));
      }
    })();
  }

  async function removeAttachment(file: AttachmentSummary) {
    await deleteAttachment(file.id);
    attachments.value = attachments.value.filter((item) => item.id !== file.id);
  }

  return {
    attachments,
    isUploading,
    uploadProgress,
    attachFile,
    handlePaste,
    removeAttachment,
    clearAttachments,
    isImageAttachment
  };
}
