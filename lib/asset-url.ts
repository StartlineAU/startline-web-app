import { z } from "zod";

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

function uploadHosts(): Set<string> {
  const bucket = process.env.AWS_S3_BUCKET || process.env.UPLOADS_BUCKET || "";
  const region = process.env.AWS_S3_REGION || process.env.AWS_REGION || "ap-southeast-2";
  return new Set(
    [
      "cdn.startlineau.com",
      hostOf(process.env.NEXT_PUBLIC_CDN_URL),
      hostOf(process.env.CDN_URL),
      bucket ? `${bucket}.s3.${region}.amazonaws.com` : null,
      bucket ? `${bucket}.s3.amazonaws.com` : null,
    ].filter((host): host is string => Boolean(host)),
  );
}

const STOCK_IMAGE_HOSTS = new Set(["images.unsplash.com"]);
const SAME_SITE_PREFIXES = ["/uploads/", "/images/"];

function isSameSiteAssetPath(value: string): boolean {
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value, "https://assets.invalid");
  } catch {
    return false;
  }
  if (url.origin !== "https://assets.invalid") return false;
  return SAME_SITE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
}

export function isAllowedAssetUrl(value: string, { allowStock = true } = {}): boolean {
  if (value === "") return true;
  if (value.startsWith("/")) return isSameSiteAssetPath(value);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  if (allowStock && STOCK_IMAGE_HOSTS.has(url.hostname)) return true;
  return uploadHosts().has(url.hostname) && url.pathname.startsWith("/uploads/");
}

const MESSAGE = "Use an image or file uploaded to Startline.";

export const assetUrl = (max = 3000) =>
  z.string().max(max).refine((value) => isAllowedAssetUrl(value), { message: MESSAGE });

export const documentUrl = (max = 2000) =>
  z.string().max(max).refine((value) => isAllowedAssetUrl(value, { allowStock: false }), { message: MESSAGE });

export const externalUrl = (max = 2000) =>
  z.string().max(max).refine((value) => {
    if (value === "") return true;
    try {
      const url = new URL(value);
      return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
    } catch {
      return false;
    }
  }, { message: "Enter a full web address starting with https://." });
