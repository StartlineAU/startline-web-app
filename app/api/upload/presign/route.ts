import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { pendingKey, uploadOwner } from "@/lib/upload-access";
import { UPLOAD_LIMITS, TYPE_MIMES, MIME_EXT, isUploadType, uploadSizeError } from "@/lib/upload-limits";
import { s3, S3_BUCKET, UPLOADS_USE_S3 } from "@/lib/s3";
import { rateLimit } from "@/lib/rate-limit";


const PRESIGN_EXPIRY_SECONDS = 300;

export async function POST(req: NextRequest) {
  const body: { type?: unknown; contentType?: unknown; size?: unknown } = await req
    .json()
    .catch(() => ({}));
  const { type, contentType, size } = body;
  if (!isUploadType(type)) {
    return NextResponse.json({ error: "Invalid upload type." }, { status: 400 });
  }

  const session = await uploadOwner(type);
  if (!session) return NextResponse.json({ error: "Unauthorised." }, { status: 401 });

  const blocked = await rateLimit(req, {
    prefix: "upload-presign",
    limit: 30,
    windowSeconds: 60,
    identifier: session.sub,
  });
  if (blocked) return blocked;

  if (!UPLOADS_USE_S3) return NextResponse.json({ mode: "proxy" });

  if (typeof contentType !== "string" || !TYPE_MIMES[type].includes(contentType)) {
    return NextResponse.json({ error: "File type not allowed for this upload." }, { status: 400 });
  }
  if (typeof size !== "number" || !Number.isFinite(size) || size <= 0) {
    return NextResponse.json({ error: "Invalid file size." }, { status: 400 });
  }
  const sizeError = uploadSizeError(type, size);
  if (sizeError) return NextResponse.json({ error: sizeError }, { status: 400 });

  const key = pendingKey(session.sub, type, `${randomUUID()}.${MIME_EXT[contentType] ?? "bin"}`);

  try {
    const { url, fields } = await createPresignedPost(s3, {
      Bucket: S3_BUCKET,
      Key: key,
      Expires: PRESIGN_EXPIRY_SECONDS,
      Fields: { "Content-Type": contentType },
      Conditions: [
        ["content-length-range", 1, UPLOAD_LIMITS[type].bytes],
        ["eq", "$Content-Type", contentType],
      ],
    });
    return NextResponse.json({ mode: "s3", url, fields, key });
  } catch (err) {
    console.error("Presign failed:", { type, size, bucket: S3_BUCKET }, err);
    return NextResponse.json({ error: "Could not start the upload. Please try again." }, { status: 500 });
  }
}
