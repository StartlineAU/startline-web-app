import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { writeFile, mkdir } from "fs/promises";
import { join } from "path";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { uploadOwner } from "@/lib/upload-access";
import { matchesMagicBytes } from "@/lib/upload-magic-bytes";
import { uploadSizeError, TYPE_MIMES, MIME_EXT, isUploadType } from "@/lib/upload-limits";
import { s3, S3_BUCKET, S3_PUBLIC_BASE_URL, UPLOADS_USE_S3 } from "@/lib/s3";
import { rateLimit } from "@/lib/rate-limit";

const useS3 = UPLOADS_USE_S3;

if (!useS3 && process.env.NODE_ENV === "production") {
  console.warn(
    "Uploads: no bucket configured (UPLOADS_BUCKET or AWS_S3_BUCKET), falling back to public/uploads. A host with a read-only filesystem will reject every upload."
  );
}

if (
  useS3 &&
  process.env.NODE_ENV === "production" &&
  !process.env.NEXT_PUBLIC_CDN_URL &&
  !process.env.CDN_URL
) {
  console.warn(
    "Uploads: no CDN base URL (CDN_URL or NEXT_PUBLIC_CDN_URL). Files will be linked directly to the private bucket and will not load."
  );
}

export async function POST(req: NextRequest) {
  const formData = await req.formData().catch(() => null);
  if (!formData) return NextResponse.json({ error: "No file provided." }, { status: 400 });
  const file = formData.get("file") as File | null;
  const type = formData.get("type") as string;
  if (!isUploadType(type)) {
    return NextResponse.json({ error: "Invalid upload type." }, { status: 400 });
  }

  const session = await uploadOwner(type);
  if (!session) return NextResponse.json({ error: "Unauthorised." }, { status: 401 });

  const blocked = await rateLimit(req, {
    prefix: "upload",
    limit: 30,
    windowSeconds: 60,
    identifier: session.sub,
  });
  if (blocked) return blocked;

  if (!file) return NextResponse.json({ error: "No file provided." }, { status: 400 });
  if (!TYPE_MIMES[type].includes(file.type)) {
    return NextResponse.json({ error: "File type not allowed for this upload." }, { status: 400 });
  }

  const sizeError = uploadSizeError(type, file.size);
  if (sizeError) {
    return NextResponse.json({ error: sizeError }, { status: 400 });
  }

  const ext = MIME_EXT[file.type] ?? "bin";
  const filename = `${randomUUID()}.${ext}`;
  const buffer = Buffer.from(await file.arrayBuffer());

  if (!matchesMagicBytes(buffer, file.type)) {
    return NextResponse.json({ error: "File content does not match its type." }, { status: 400 });
  }

  try {
    if (useS3) {
      const key = `uploads/${session.sub}/${type}/${filename}`;
      await s3.send(
        new PutObjectCommand({
          Bucket: S3_BUCKET,
          Key: key,
          Body: buffer,
          ContentType: file.type,
          ...(type === "document" ? { ContentDisposition: "attachment" } : {}),
        })
      );
      return NextResponse.json({ fileUrl: `${S3_PUBLIC_BASE_URL}/${key}` });
    }

    const dir = join(process.cwd(), "public", "uploads", type);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, filename), buffer);
    return NextResponse.json({ fileUrl: `/uploads/${type}/${filename}` });
  } catch (err) {
    console.error("Upload failed:", { type, size: file.size, useS3 }, err);
    return NextResponse.json({ error: "Upload failed. Please try again." }, { status: 500 });
  }
}
