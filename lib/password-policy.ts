
export interface PasswordRule {
  id: string;
  label: string;
  test: (password: string) => boolean;
}

export const PASSWORD_RULES: readonly PasswordRule[] = [
  { id: "length", label: "At least 8 characters", test: (p) => p.length >= 8 },
  { id: "uppercase", label: "One uppercase letter", test: (p) => /[A-Z]/.test(p) },
  { id: "lowercase", label: "One lowercase letter", test: (p) => /[a-z]/.test(p) },
  { id: "number", label: "One number", test: (p) => /[0-9]/.test(p) },
];

export interface PasswordRuleResult extends PasswordRule {
  met: boolean;
}

export interface PasswordCheck {
  results: PasswordRuleResult[];
  valid: boolean;
  firstFailure: PasswordRule | null;
}

export function checkPassword(password: string): PasswordCheck {
  const results = PASSWORD_RULES.map((rule) => ({ ...rule, met: rule.test(password) }));
  const firstFailure = results.find((r) => !r.met) ?? null;
  return {
    results,
    valid: firstFailure === null,
    firstFailure: firstFailure ? { id: firstFailure.id, label: firstFailure.label, test: firstFailure.test } : null,
  };
}

export function isPasswordValid(password: string): boolean {
  return PASSWORD_RULES.every((rule) => rule.test(password));
}

export const PASSWORD_POLICY_SUMMARY =
  "8+ characters with an uppercase letter, a lowercase letter and a number.";
