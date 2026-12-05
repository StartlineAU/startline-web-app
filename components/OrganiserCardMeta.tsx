"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import OrganiserRating from "@/components/OrganiserRating";
import type { OrganiserRating as Rating } from "@/lib/reviews";

type Props = {
  organiserId: string;
  name: string;
  logoUrl?: string | null;
  rating?: Rating | null;
  className?: string;
  nameClassName?: string;
  stopPropagation?: boolean;
  nestedInLink?: boolean;
};

export default function OrganiserCardMeta({
  organiserId,
  name,
  logoUrl,
  rating,
  className,
  nameClassName,
  stopPropagation = false,
  nestedInLink = false,
}: Props) {
  const router = useRouter();
  const href = `/organisers/${organiserId}`;
  const nameClass = cn(
    "chip-sm font-headline text-[10px] font-medium uppercase tracking-widest transition-colors truncate min-w-0 text-left py-[15px] -my-[15px]",
    nameClassName ?? "text-muted hover:text-primary",
  );

  const avatar = (
    <span className="relative w-6 h-6 rounded-md overflow-hidden bg-dark-lighter shrink-0">
      {logoUrl ? (
        <Image src={logoUrl} alt="" fill className="object-cover" sizes="24px" />
      ) : (
        <span className="w-full h-full flex items-center justify-center font-headline text-[11px] font-black text-primary">
          {name.charAt(0).toUpperCase()}
        </span>
      )}
    </span>
  );

  return (
    <div className={cn("flex items-center gap-2 min-w-0", className)}>
      {avatar}
      {nestedInLink ? (
        <button
          type="button"
          className={nameClass}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            router.push(href);
          }}
        >
          {name}
        </button>
      ) : (
        <Link
          href={href}
          onClick={stopPropagation ? (e) => e.stopPropagation() : undefined}
          className={nameClass}
        >
          {name}
        </Link>
      )}
      <OrganiserRating rating={rating} />
    </div>
  );
}
