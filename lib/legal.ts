import { PLATFORM_FEE_FIXED_CENTS, PLATFORM_FEE_PERCENT, STRIPE_FEE_FIXED_CENTS, STRIPE_FEE_PERCENT } from "@/lib/platform-fee";


export const LEGAL_ENTITY_NAME = "Startline Pty Ltd";
export const LEGAL_ENTITY_ABN = "85 775 067 904";

export const LEGAL_CONTACT_EMAIL = "admin@startlineau.com";

export const LEGAL_JURISDICTION = "Victoria";

export const TERMS_LAST_UPDATED = "22 November 2026";
export const PRIVACY_LAST_UPDATED = "5 December 2026";
export const COOKIES_LAST_UPDATED = "22 November 2026";

export const STRIPE_FEE_DESCRIPTION = `${(STRIPE_FEE_PERCENT * 100).toFixed(2).replace(/\.?0+$/, "")}% plus A$${(STRIPE_FEE_FIXED_CENTS / 100).toFixed(2)}`;

export const PLATFORM_FEE_DESCRIPTION = `${(PLATFORM_FEE_PERCENT * 100).toFixed(2).replace(/\.?0+$/, "")}% of the ticket price plus A$${(PLATFORM_FEE_FIXED_CENTS / 100).toFixed(2)}`;
