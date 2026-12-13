import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { env } from "../config/env.js";

const localUploadDirectory = path.resolve(process.cwd(), "uploads");
let s3Client: S3Client | null = null;

export function storageDriver() {
  return env.STORAGE_DRIVER;
}

function getS3Client() {
  if (!env.S3_BUCKET) {
    throw new Error("S3_BUCKET is required when STORAGE_DRIVER=s3");
  }
  s3Client ??= new S3Client({
    region: env.S3_REGION,
    endpoint: env.S3_ENDPOINT,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    credentials:
      env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
        ? {
            accessKeyId: env.S3_ACCESS_KEY_ID,
            secretAccessKey: env.S3_SECRET_ACCESS_KEY
          }
        : undefined
  });
  return s3Client;
}

export async function putStoredFile(
  buffer: Buffer,
  extension: string,
  folder: "attachments" | "knowledge",
  contentType?: string
) {
  const name = `${randomUUID()}${extension}`;

  if (env.STORAGE_DRIVER === "s3") {
    const bucket = env.S3_BUCKET;
    if (!bucket) throw new Error("S3_BUCKET is required when STORAGE_DRIVER=s3");
    const key = `${folder}/${name}`;
    await getS3Client().send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: buffer,
        ContentType: contentType
      })
    );
    return `s3://${bucket}/${key}`;
  }

  const directory = path.join(localUploadDirectory, folder);
  await mkdir(directory, { recursive: true });
  const storagePath = path.join(directory, name);
  await writeFile(storagePath, buffer);
  return storagePath;
}

export async function getStoredFile(value: string): Promise<Buffer> {
  if (value.startsWith("s3://")) {
    const [bucket, ...keyParts] = value.slice("s3://".length).split("/");
    const key = keyParts.join("/");
    if (!bucket || !key) throw new Error("Invalid S3 storage path");
    const response = await getS3Client().send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const bytes = await response.Body?.transformToByteArray();
    if (!bytes) throw new Error("Stored file is empty");
    return Buffer.from(bytes);
  }

  return readFile(value);
}

export async function deleteStoredFile(value: string | null | undefined) {
  if (!value) return;

  if (value.startsWith("s3://")) {
    const [bucket, ...keyParts] = value.slice("s3://".length).split("/");
    const key = keyParts.join("/");
    if (!bucket || !key) return;
    await getS3Client().send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    return;
  }

  await unlink(value).catch(() => undefined);
}

export async function deleteStoredFiles(values: Array<string | null | undefined>) {
  await Promise.allSettled(values.map((value) => deleteStoredFile(value)));
}
