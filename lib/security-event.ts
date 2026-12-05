import prisma from "@/lib/prisma";

export async function recordSecurityEvent(params: {
  type: string;
  action?: string;
  key?: string;
  ip?: string;
  userId?: string;
  meta?: Record<string, unknown>;
}) {
  try {
    await prisma.securityEvent.create({
      data: {
        type:   params.type,
        action: params.action,
        key:    params.key,
        ip:     params.ip,
        userId: params.userId,
        meta:   params.meta as any,
      },
    });
  } catch (err) {
    console.error("SecurityEvent write failed:", err);
  }
}
