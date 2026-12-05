import type { Instrumentation } from "next";

export function register() {
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  const { reportError, toErrorReport } = await import("@/lib/error-reporting");
  reportError(
    toErrorReport(error, {
      source: "server",
      path: request.path,
      method: request.method,
      kind: `${context.routerKind}:${context.routeType}`,
    }),
  );
};
