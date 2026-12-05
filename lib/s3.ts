import { S3Client } from "@aws-sdk/client-s3";

export const S3_REGION =
  process.env.AWS_S3_REGION || process.env.AWS_REGION || "ap-southeast-2";

export const S3_BUCKET =
  process.env.AWS_S3_BUCKET || process.env.UPLOADS_BUCKET || "";

export const S3_PUBLIC_BASE_URL =
  process.env.NEXT_PUBLIC_CDN_URL ||
  process.env.CDN_URL ||
  (S3_BUCKET ? `https://${S3_BUCKET}.s3.${S3_REGION}.amazonaws.com` : "");

export const s3 = new S3Client({ region: S3_REGION });

export const UPLOADS_USE_S3 =
  !!S3_BUCKET &&
  (process.env.NODE_ENV === "production" || process.env.UPLOAD_TO_S3 === "true");
