import Image from "next/image";
import Link from "next/link";
import { LegalFooter } from "../LegalFooter";

export default function WaitlistLegalLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative min-h-screen bg-dark-darker pb-16">
      <header className="max-w-[1440px] mx-auto px-4 sm:px-6 pt-8">
        <Link href="/" aria-label="Startline home" className="inline-block">
          <Image src="/images/logo-title.png" alt="Startline" width={120} height={26} priority className="h-[26px] w-auto" />
        </Link>
      </header>
      {children}
      <LegalFooter />
    </div>
  );
}
