import type Stripe from "stripe";
import prisma from "@/lib/prisma";


export const PENDING_ORDER_TTL_MS = 24 * 60 * 60 * 1000;

export function isPrivateOrderKey(key: string): boolean {
  return /^participant\d+$/.test(key) || ["teams", "userName", "userEmail", "userId"].includes(key);
}

export function splitOrderMetadata(metadata: Record<string, string>): {
  stripe: Record<string, string>;
  private: Record<string, string>;
} {
  const stripe: Record<string, string> = {};
  const privateFields: Record<string, string> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (isPrivateOrderKey(key)) privateFields[key] = value;
    else stripe[key] = value;
  }
  return { stripe, private: privateFields };
}

export async function createPendingOrder(
  eventId: string,
  fields: Record<string, string>,
  now = new Date(),
): Promise<string> {
  const order = await prisma.pendingOrder.create({
    data: { eventId, fields, expiresAt: new Date(now.getTime() + PENDING_ORDER_TTL_MS) },
    select: { id: true },
  });
  return order.id;
}

function asStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
    if (typeof field === "string") out[key] = field;
  }
  return out;
}

export async function orderMetadata(meta: Stripe.Metadata): Promise<{
  meta: Stripe.Metadata;
  missing: boolean;
}> {
  if (!meta.orderId) return { meta, missing: false };
  const order = await prisma.pendingOrder.findUnique({
    where: { id: meta.orderId },
    select: { eventId: true, fields: true },
  });
  if (!order || order.eventId !== meta.eventId) return { meta, missing: true };
  return { meta: { ...meta, ...asStringRecord(order.fields) }, missing: false };
}

export async function pendingOrderIsLive(meta: Stripe.Metadata, now = new Date()): Promise<boolean> {
  if (!meta.orderId) return true;
  const order = await prisma.pendingOrder.findUnique({
    where: { id: meta.orderId },
    select: { eventId: true, expiresAt: true },
  });
  return Boolean(order && order.eventId === meta.eventId && order.expiresAt > now);
}

export async function deletePendingOrder(orderId: string | undefined): Promise<void> {
  if (!orderId) return;
  await prisma.pendingOrder.deleteMany({ where: { id: orderId } });
}

export async function purgeExpiredPendingOrders(now = new Date()): Promise<number> {
  const { count } = await prisma.pendingOrder.deleteMany({
    where: { expiresAt: { lt: new Date(now.getTime() - 60 * 60 * 1000) } },
  });
  return count;
}
