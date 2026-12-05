"use client";

import { usePathname } from "next/navigation";
import Footer from "@/components/Footer";
import PortalFooter from "@/components/PortalFooter";
import { organiserHref } from "@/lib/portal-domains";
import { usePortalHost } from "@/lib/use-portal-host";

function usesCompactFooter(pathname: string): boolean {
  return (
    pathname === "/events" ||
    pathname === "/activity" ||
    pathname === "/profile" ||
    pathname.startsWith("/profile/")
  );
}

export default function SiteFooter() {
  const pathname = usePathname() ?? "";
  const organiserLogin = organiserHref("/organiser", usePortalHost());
  return usesCompactFooter(pathname)
    ? <PortalFooter organiserLoginHref={organiserLogin} />
    : <Footer />;
}
