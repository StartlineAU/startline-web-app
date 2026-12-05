
export interface AbnResult {
  abn:        string;
  entityName: string;
  entityType: string;
  status:     "Active" | "Cancelled" | string;
  state:      string;
  postcode:   string;
}

const ABR_LOOKUP_URL = "https://abr.business.gov.au/json/AbnDetails.aspx";

function parseBody(body: string): Record<string, unknown> | null {
  const trimmed = body.trim();
  const jsonp   = trimmed.match(/^[A-Za-z_$][\w$]*\s*\(([\s\S]*)\)\s*;?$/);

  try {
    const parsed: unknown = JSON.parse(jsonp ? jsonp[1] : trimmed);
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function firstBusinessName(value: unknown): string {
  if (!Array.isArray(value)) return "";
  const first: unknown = value[0];
  if (!first || typeof first !== "object") return "";
  return text((first as { OrganisationName?: unknown }).OrganisationName);
}

export async function lookupAbn(abn: string): Promise<AbnResult | null> {
  const guid = process.env.ABR_GUID;
  if (!guid) return null;

  const clean = abn.replace(/\s/g, "");
  if (!clean) return null;

  const url = new URL(ABR_LOOKUP_URL);
  url.searchParams.set("abn", clean);
  url.searchParams.set("guid", guid);

  const res = await fetch(url, { next: { revalidate: 86400 }, signal: AbortSignal.timeout(5_000) });
  if (!res.ok) return null;

  const data = parseBody(await res.text());
  if (!data || data.Message) return null;
  if (!data.Abn) return null;

  return {
    abn:        text(data.Abn),
    entityName: text(data.EntityName) || firstBusinessName(data.BusinessName),
    entityType: text(data.EntityTypeName),
    status:     text(data.AbnStatus),
    state:      text(data.AddressState),
    postcode:   text(data.AddressPostcode),
  };
}

export const MIN_ABN_DIGITS = 9;

export function hasAbn(abn: string | null | undefined): boolean {
  return (abn?.replace(/\D/g, "").length ?? 0) >= MIN_ABN_DIGITS;
}

export const ABN_REQUIRED_MESSAGE =
  "An ABN is required to host paid events on Startline. Add your ABN in Payments or onboarding, or use external registration.";

const ABN_WEIGHTS = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];

export function isValidAbn(abn: string): boolean {
  const digits = abn.replace(/\s/g, "");
  if (!/^\d{11}$/.test(digits)) return false;
  const values = digits.split("").map(Number);
  values[0] -= 1;
  const sum = values.reduce((total, digit, index) => total + digit * ABN_WEIGHTS[index], 0);
  return sum % 89 === 0;
}
