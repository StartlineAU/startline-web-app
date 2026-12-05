
export type UploadType = "logo" | "cover" | "photo" | "avatar" | "document";

export const UPLOAD_LIMITS: Record<UploadType, { bytes: number; label: string }> = {
  logo:     { bytes: 25 * 1024 * 1024,  label: "Image must be 25 MB or smaller."  },
  cover:    { bytes: 25 * 1024 * 1024,  label: "Image must be 25 MB or smaller."  },
  photo:    { bytes: 25 * 1024 * 1024,  label: "Image must be 25 MB or smaller."  },
  avatar:   { bytes: 25 * 1024 * 1024,  label: "Image must be 25 MB or smaller."  },
  document: { bytes: 15 * 1024 * 1024,  label: "PDF must be 15 MB or smaller."    },
};

export const MAX_GALLERY_PHOTOS = 8;

export function uploadSizeError(type: string, size: number): string | null {
  const limit = UPLOAD_LIMITS[type as UploadType];
  if (!limit) return null;
  return size > limit.bytes ? limit.label : null;
}

export const TYPE_MIMES: Record<UploadType, string[]> = {
  logo:     ["image/jpeg", "image/png", "image/webp"],
  cover:    ["image/jpeg", "image/png", "image/webp"],
  photo:    ["image/jpeg", "image/png", "image/webp"],
  avatar:   ["image/jpeg", "image/png", "image/webp"],
  document: ["application/pdf"],
};

export const MIME_EXT: Record<string, string> = {
  "image/jpeg":      "jpg",
  "image/png":       "png",
  "image/webp":      "webp",
  "image/gif":       "gif",
  "video/mp4":       "mp4",
  "video/webm":      "webm",
  "video/quicktime": "mov",
  "video/avi":       "avi",
  "video/ogg":       "ogv",
  "application/pdf": "pdf",
};

export const UPLOAD_TYPES = Object.keys(TYPE_MIMES) as UploadType[];

export function isUploadType(value: unknown): value is UploadType {
  return typeof value === "string" && Object.hasOwn(TYPE_MIMES, value);
}
