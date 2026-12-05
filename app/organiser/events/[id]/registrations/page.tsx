import { redirect } from "next/navigation";

export default async function RegistrationsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(`/organiser/events/${id}/dashboard?panel=manage`);
}
