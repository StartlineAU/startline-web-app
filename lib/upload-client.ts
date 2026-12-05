import { UploadType, UPLOAD_LIMITS, uploadSizeError } from "@/lib/upload-limits";


export class UploadError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "UploadError";
    this.status = status;
  }
}

const GENERIC = "Upload failed. Please try again.";

async function errorFrom(res: Response, fallback = GENERIC): Promise<UploadError> {
  const data: { error?: string } = await res.json().catch(() => ({}));
  return new UploadError(data.error || fallback, res.status);
}

async function uploadThroughServer(file: File, type: UploadType): Promise<string> {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("type", type);
  const res = await fetch("/api/upload", { method: "POST", body: fd });
  if (!res.ok) throw await errorFrom(res);
  const { fileUrl } = await res.json();
  return fileUrl as string;
}

export async function uploadFile(file: File, type: UploadType): Promise<string> {
  const tooBig = uploadSizeError(type, file.size);
  if (tooBig) throw new UploadError(tooBig, 400);

  const presignRes = await fetch("/api/upload/presign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type, contentType: file.type, size: file.size }),
  });
  if (!presignRes.ok) throw await errorFrom(presignRes);

  const presign: {
    mode: "proxy" | "s3";
    url?: string;
    fields?: Record<string, string>;
    key?: string;
  } = await presignRes.json();

  if (presign.mode === "proxy") return uploadThroughServer(file, type);

  const { url, fields, key } = presign;
  if (!url || !fields || !key) throw new UploadError(GENERIC, 500);

  const fd = new FormData();
  for (const [name, value] of Object.entries(fields)) fd.append(name, value);
  fd.append("file", file);

  let s3Res: Response;
  try {
    s3Res = await fetch(url, { method: "POST", body: fd });
  } catch {
    throw new UploadError("Could not reach the upload service. Check your connection and try again.", 0);
  }
  if (!s3Res.ok) {
    const detail = await s3Res.text().catch(() => "");
    if (detail.includes("EntityTooLarge")) {
      throw new UploadError(UPLOAD_LIMITS[type].label, 400);
    }
    throw new UploadError(GENERIC, s3Res.status);
  }

  const completeRes = await fetch("/api/upload/complete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key, type, contentType: file.type }),
  });
  if (!completeRes.ok) throw await errorFrom(completeRes);
  const { fileUrl } = await completeRes.json();
  return fileUrl as string;
}
