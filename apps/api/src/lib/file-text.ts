import path from "node:path";
import mammoth from "mammoth";
import pdf from "pdf-parse/lib/pdf-parse.js";
import readXlsxFile, { readSheetNames } from "read-excel-file/node";

export const textExtensions = new Set([".txt", ".md", ".csv", ".json", ".log"]);
export const imageExtensions = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
export const supportedExtensions = new Set([...textExtensions, ".pdf", ".docx", ".xlsx"]);
export const attachmentExtensions = new Set([...supportedExtensions, ...imageExtensions]);

const pdfSignature = Buffer.from("%PDF-", "ascii");
const zipSignature = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const jpegSignature = Buffer.from([0xff, 0xd8, 0xff]);

export function isImageExtension(extension: string) {
  return imageExtensions.has(extension);
}

export function imageMimeType(extension: string) {
  switch (extension) {
    case ".png": return "image/png";
    case ".jpg":
    case ".jpeg": return "image/jpeg";
    case ".webp": return "image/webp";
    case ".gif": return "image/gif";
    default: return "application/octet-stream";
  }
}

export function validateFileSignature(buffer: Buffer, extension: string) {
  if (extension === ".png") {
    return buffer.subarray(0, 8).equals(pngSignature)
      ? null
      : "文件内容与 PNG 图片格式不匹配。";
  }

  if (extension === ".jpg" || extension === ".jpeg") {
    return buffer.subarray(0, 3).equals(jpegSignature)
      ? null
      : "文件内容与 JPEG 图片格式不匹配。";
  }

  if (extension === ".gif") {
    const header = buffer.subarray(0, 6).toString("ascii");
    return header === "GIF87a" || header === "GIF89a"
      ? null
      : "文件内容与 GIF 图片格式不匹配。";
  }

  if (extension === ".webp") {
    const isWebp = buffer.length >= 12 &&
      buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
      buffer.subarray(8, 12).toString("ascii") === "WEBP";
    return isWebp ? null : "文件内容与 WebP 图片格式不匹配。";
  }

  if (extension === ".pdf") {
    return buffer.subarray(0, 5).equals(pdfSignature)
      ? null
      : "文件内容与 PDF 格式不匹配。";
  }

  if (extension === ".docx" || extension === ".xlsx") {
    return buffer.subarray(0, 4).equals(zipSignature)
      ? null
      : "文件内容与 Office 文档格式不匹配。";
  }

  if (textExtensions.has(extension)) {
    if (buffer.includes(0)) {
      return "文本文件包含无效的二进制内容。";
    }

    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      return "文本文件不是有效的 UTF-8 编码。";
    }

    if (extension === ".json") {
      try {
        JSON.parse(text);
      } catch {
        return "JSON 文件格式不正确。";
      }
    }
  }

  return null;
}

export async function extractText(buffer: Buffer, extension: string) {
  if (isImageExtension(extension)) return "";
  if (textExtensions.has(extension)) return buffer.toString("utf8");
  if (extension === ".pdf") return (await pdf(buffer)).text;
  if (extension === ".docx") return (await mammoth.extractRawText({ buffer })).value;
  if (extension === ".xlsx") {
    const sheetNames = await readSheetNames(buffer);
    const sections: string[] = [];
    for (const sheet of sheetNames) {
      const rows = await readXlsxFile(buffer, { sheet });
      sections.push(
        `# ${sheet}\n${rows
          .map((row) =>
            row
              .map((cell) =>
                csvCell(
                  cell == null
                    ? ""
                    : cell instanceof Date
                      ? cell.toISOString()
                      : String(cell)
                )
              )
              .join(",")
          )
          .join("\n")}`
      );
    }
    return sections.join("\n\n");
  }
  return "";
}

export function sanitizeFilename(filename: string) {
  return path
    .basename(filename)
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_")
    .slice(0, 191);
}

export function chunkText(text: string, maxChars = 900, overlap = 150) {
  const normalized = text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();

  if (!normalized) return [];

  const chunks: string[] = [];
  let start = 0;

  while (start < normalized.length) {
    let end = Math.min(normalized.length, start + maxChars);
    if (end < normalized.length) {
      const newline = normalized.lastIndexOf("\n", end);
      if (newline > start + maxChars * 0.55) end = newline;
    }

    const chunk = normalized.slice(start, end).trim();
    if (chunk) chunks.push(chunk);
    if (end >= normalized.length) break;
    start = Math.max(start + 1, end - overlap);
  }

  return chunks;
}

function csvCell(value: string) {
  return /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}
