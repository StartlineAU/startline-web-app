import prisma from "./prisma";
import { reportCaught } from "./error-reporting";


export async function writeAuditLog(params: {
  adminId: string;
  action: string;
  targetType: string;
  targetId: string;
  meta?: Record<string, unknown>;
}) {
  try {
    await prisma.adminAuditLog.create({
      data: {
        adminId:    params.adminId,
        action:     params.action,
        targetType: params.targetType,
        targetId:   params.targetId,
        meta:       params.meta as any,
      },
    });
  } catch (err) {
    console.error("Audit log write failed:", err);
    reportCaught(err, "audit:write");
  }
}
