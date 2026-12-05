"use client";

import { Check, Circle } from "lucide-react";
import { checkPassword } from "@/lib/password-policy";

interface PasswordRequirementsProps {
  password: string;
  visible?: boolean;
  className?: string;
}

export default function PasswordRequirements({
  password,
  visible = true,
  className = "",
}: PasswordRequirementsProps) {
  const { results } = checkPassword(password);

  if (!visible) return null;

  return (
    <ul
      className={`mt-2 space-y-1 ${className}`}
      aria-label="Password requirements"
      data-testid="password-requirements"
    >
      {results.map((rule) => (
        <li
          key={rule.id}
          data-testid={`password-rule-${rule.id}`}
          data-met={rule.met}
          className={`flex items-center gap-1.5 font-headline text-[11px] tracking-wide transition-colors ${
            rule.met ? "text-primary" : "text-muted-dark"
          }`}
        >
          {rule.met
            ? <Check className="w-3 h-3 flex-shrink-0" aria-hidden="true" />
            : <Circle className="w-3 h-3 flex-shrink-0" aria-hidden="true" />}
          <span>{rule.label}</span>
          <span className="sr-only">{rule.met ? " met" : " not met"}</span>
        </li>
      ))}
    </ul>
  );
}
