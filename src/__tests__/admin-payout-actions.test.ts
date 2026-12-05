import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// The two admin actions on /admin/payouts (#636): record money recovered from
// an organiser, and resolve a refund that failed after Stripe accepted it.

const mocks = vi.hoisted(() => ({
  getAdminSession: vi.fn(),
  markRecovered: vi.fn(),
  resolveFailedRefund: vi.fn(),
  writeAuditLog: vi.fn(),
}));

vi.mock("@/lib/amplify-server", () => ({ getAdminSession: mocks.getAdminSession }));
vi.mock("@/lib/organiser-recovery", () => ({ markRecovered: mocks.markRecovered }));
vi.mock("@/lib/refund-failures", () => ({ resolveFailedRefund: mocks.resolveFailedRefund }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));

import { POST as recover } from "@/app/api/admin/payouts/recovery/route";
import { POST as resolve } from "@/app/api/admin/payouts/failed-refunds/route";

const post = (handler: (req: NextRequest) => Promise<Response>, body: unknown) =>
  handler(
    new NextRequest("http://localhost/api/admin/payouts/x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAdminSession.mockResolvedValue({ sub: "admin-1" });
  mocks.markRecovered.mockResolvedValue({ eventId: "evt-1", cents: 5000 });
  mocks.resolveFailedRefund.mockResolvedValue(true);
});

describe("POST /api/admin/payouts/recovery", () => {
  it("is admin only", async () => {
    mocks.getAdminSession.mockResolvedValue(null);
    expect((await post(recover, { adjustmentId: "adj-1" })).status).toBe(401);
    expect(mocks.markRecovered).not.toHaveBeenCalled();
  });

  it("records the recovery and audits it against the event", async () => {
    const res = await post(recover, { adjustmentId: "adj-1" });
    expect(res.status).toBe(200);
    expect(mocks.writeAuditLog).toHaveBeenCalledWith({
      adminId: "admin-1",
      action: "ORGANISER_RECOVERY_RECORDED",
      targetType: "event",
      targetId: "evt-1",
      meta: { adjustmentId: "adj-1", cents: 5000 },
    });
  });

  it("refuses a record that is not owed, without an audit entry", async () => {
    mocks.markRecovered.mockResolvedValue(null);
    expect((await post(recover, { adjustmentId: "adj-1" })).status).toBe(409);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("needs an adjustment id", async () => {
    expect((await post(recover, {})).status).toBe(400);
  });
});

describe("POST /api/admin/payouts/failed-refunds", () => {
  it("is admin only", async () => {
    mocks.getAdminSession.mockResolvedValue(null);
    expect((await post(resolve, { registrationId: "reg-1", note: "Bank transfer." })).status).toBe(401);
  });

  it("needs a note saying how the athlete was paid back", async () => {
    expect((await post(resolve, { registrationId: "reg-1", note: "   " })).status).toBe(400);
    expect(mocks.resolveFailedRefund).not.toHaveBeenCalled();
  });

  it("resolves the failure and keeps the note in the audit log", async () => {
    const res = await post(resolve, { registrationId: "reg-1", note: "Bank transfer, ref 123." });
    expect(res.status).toBe(200);
    expect(mocks.resolveFailedRefund).toHaveBeenCalledWith("reg-1");
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "REFUND_FAILURE_RESOLVED",
        targetType: "registration",
        targetId: "reg-1",
        meta: { note: "Bank transfer, ref 123." },
      }),
    );
  });

  it("refuses one that is not waiting to be resolved", async () => {
    mocks.resolveFailedRefund.mockResolvedValue(false);
    expect((await post(resolve, { registrationId: "reg-1", note: "Done." })).status).toBe(409);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });
});
