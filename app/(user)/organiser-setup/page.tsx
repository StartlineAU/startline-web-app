import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getOrganiserSession } from "@/lib/amplify-server";
import { organiserHref } from "@/lib/portal-domains";
import OrganiserSetupForm from "@/components/organiser/OrganiserSetupForm";

export default async function OrganiserSetupPage() {
  const session = await getOrganiserSession();
  if (session) redirect(organiserHref("/organiser/dashboard", (await headers()).get("host")));

  return <OrganiserSetupForm />;
}
