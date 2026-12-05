import { redirect } from "next/navigation";

export default async function SupportRedirect({
  searchParams,
}: {
  searchParams: Promise<{ event?: string | string[]; registration?: string | string[] }>;
}) {
  const { event, registration } = await searchParams;
  const query = new URLSearchParams();
  if (typeof registration === "string") query.set("registration", registration);
  if (typeof event === "string") query.set("event", event);
  const qs = query.toString();
  redirect(qs ? `/refunds?${qs}` : "/refunds");
}
