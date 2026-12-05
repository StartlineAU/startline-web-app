
const PERSON_NAME = /^[\p{L}\p{M}][\p{L}\p{M} '’.\-]*$/u;

const CONTACT_NAME = /^[\p{L}\p{M}][\p{L}\p{M} '’.\-()&,]*$/u;

const TEAM_NAME = /^[\p{L}\p{M}\p{Nd}][\p{L}\p{M}\p{Nd} ]*$/u;

const PHONE_CHARS = /^\+?[\d\s()\-]+$/;
const PHONE_MIN_DIGITS = 6;
const PHONE_MAX_DIGITS = 15;

export const PERSON_NAME_HINT = "Use letters, spaces, apostrophes, hyphens and full stops only.";
export const CONTACT_NAME_HINT = "Use letters, spaces and basic punctuation only.";
export const TEAM_NAME_HINT = "Use letters, numbers and spaces only.";
export const PHONE_HINT = "Enter a valid phone number using digits, spaces and an optional leading +.";

export function isValidPersonName(value: string): boolean {
  return PERSON_NAME.test(value.trim());
}

export function isValidContactName(value: string): boolean {
  return CONTACT_NAME.test(value.trim());
}

export function isValidTeamName(value: string): boolean {
  return TEAM_NAME.test(value);
}

export function isValidPhone(value: string): boolean {
  const trimmed = value.trim();
  if (!PHONE_CHARS.test(trimmed)) return false;
  const digits = trimmed.replace(/\D/g, "").length;
  return digits >= PHONE_MIN_DIGITS && digits <= PHONE_MAX_DIGITS;
}
