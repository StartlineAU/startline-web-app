import prisma from "@/lib/prisma";
import { getClientIp } from "@/lib/client-ip";
import { NextRequest, NextResponse } from "next/server";

export type RateLimitBudget = {
  prefix: string;
  limit: number;
  windowSeconds: number;
};

export type RateLimitOptions = {
  prefix: string;
  limit: number;
  windowSeconds: number;
  identifier?: string;
  failClosed?: boolean;
  aggregate?: RateLimitBudget;
};

type Row = { count: number; resetAt: Date };

export const BILLABLE_LOOKUP_BUDGET: RateLimitBudget = {
  prefix: "billable-lookup",
  limit: 120,
  windowSeconds: 60,
};

export async function rateLimit(
  req: NextRequest,
  opts: RateLimitOptions,
): Promise<NextResponse | null> {
  const key = `${opts.prefix}:${opts.identifier ?? getClientIp(req)}`;

  const caller = await bump(key, opts.windowSeconds);
  if (!caller) return opts.failClosed ? unavailable() : null;
  if (caller.count > opts.limit) return blocked(opts.limit, caller.resetAt);

  if (opts.aggregate) {
    const shared = await bump(`${opts.aggregate.prefix}:all`, opts.aggregate.windowSeconds);
    if (!shared) return opts.failClosed ? unavailable() : null;
    if (shared.count > opts.aggregate.limit) {
      return blocked(opts.aggregate.limit, shared.resetAt);
    }
  }

  return null;
}

export async function rateLimitPaid(
  req: NextRequest,
  opts: Omit<RateLimitOptions, "failClosed" | "aggregate">,
): Promise<NextResponse | null> {
  return rateLimit(req, {
    ...opts,
    failClosed: true,
    aggregate: BILLABLE_LOOKUP_BUDGET,
  });
}

async function bump(key: string, windowSeconds: number): Promise<Row | null> {
  try {
    const rows = await prisma.$queryRaw<Row[]>`
      INSERT INTO "rate_limits" ("key", "count", "resetAt")
      VALUES (${key}, 1, now() + make_interval(secs => ${windowSeconds}))
      ON CONFLICT ("key") DO UPDATE
      SET "count" = CASE
            WHEN "rate_limits"."resetAt" <= now() THEN 1
            ELSE "rate_limits"."count" + 1
          END,
          "resetAt" = CASE
            WHEN "rate_limits"."resetAt" <= now()
              THEN now() + make_interval(secs => ${windowSeconds})
            ELSE "rate_limits"."resetAt"
          END
      RETURNING "count", "resetAt"
    `;
    return rows[0] ?? null;
  } catch (err) {
    console.error("[rate-limit] counter unavailable:", err);
    return null;
  }
}

function blocked(limit: number, resetAt: Date): NextResponse {
  const retryAfter = Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000));
  return NextResponse.json(
    { error: "Too many requests. Please try again later." },
    {
      status: 429,
      headers: {
        "Retry-After": String(retryAfter),
        "X-RateLimit-Limit": String(limit),
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": String(resetAt.getTime()),
      },
    },
  );
}

function unavailable(): NextResponse {
  return NextResponse.json(
    {
      error: "This lookup is temporarily unavailable. Please try again shortly.",
      code: "LIMIT_UNAVAILABLE",
    },
    { status: 503 },
  );
}
