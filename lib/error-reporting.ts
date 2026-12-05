
export const ERROR_MARKER = "STARTLINE_ERROR";

export const CLIENT_ERROR_MARKER = "STARTLINE_CLIENT_ERROR";

export type ErrorSource = "server" | "client";

export interface ErrorReport {
  source: ErrorSource;
  message: string;
  name?: string;
  stack?: string;
  digest?: string;
  path?: string;
  method?: string;
  kind?: string;
  via?: string;
}

const MAX_MESSAGE = 1_000;
const MAX_STACK = 4_000;

function clip(value: unknown, max: number): string | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined;
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

export function stripQuery(path: unknown): string | undefined {
  if (typeof path !== "string" || path.length === 0) return undefined;
  return clip(path.split(/[?#]/)[0], 300);
}

export function toErrorReport(
  error: unknown,
  context: Omit<ErrorReport, "message" | "name" | "stack">,
): ErrorReport {
  const err = error instanceof Error ? error : null;
  const message = err?.message ?? (typeof error === "string" ? error : "Unknown error");
  const digest = (error as { digest?: unknown } | null)?.digest;
  return {
    ...context,
    path: stripQuery(context.path),
    message: clip(message, MAX_MESSAGE) ?? "Unknown error",
    name: clip(err?.name, 100),
    stack: clip(err?.stack, MAX_STACK),
    digest: context.digest ?? (typeof digest === "string" ? clip(digest, 100) : undefined),
  };
}

export function formatErrorLine(report: ErrorReport): string {
  const env = (process.env.ENV ?? process.env.NODE_ENV ?? "unknown").replace(/\s+/g, "-");
  const marker = report.source === "client" ? CLIENT_ERROR_MARKER : ERROR_MARKER;
  return `${marker} env=${env} ${JSON.stringify({ ...report, env })}`;
}

export function reportError(report: ErrorReport): void {
  console.error(formatErrorLine(report));
}

export function reportCaught(error: unknown, where: string): void {
  reportError(toErrorReport(error, { source: "server", kind: where }));
}
