import Link from "next/link";
import Image from "next/image";
import { MapPin, Clock, Users, ArrowRight } from "lucide-react";
import type { UserEvent } from "@/types";
import { EVENT_TYPE_LABELS, STATE_LABELS } from "@/types";
import { cn, formatShortDate, formatTime, formatCompetitionFormat, stripHtml } from "@/lib/utils";
import OrganiserCardMeta from "@/components/OrganiserCardMeta";
import SaveEventButton from "@/components/SaveEventButton";

interface EventCardProps {
  event: UserEvent;
  className?: string;
  cardClassName?: string;
  /**
   * Open something in place instead of navigating (Activity's ticket overlay).
   * The link keeps its href, so a modified click or "open in new tab" still
   * reaches the event page.
   */
  onOpen?: () => void;
  /** Drop the heart, e.g. on an event the visitor is already entered in. */
  hideSave?: boolean;
  /** Drop the price row, e.g. on an event the visitor has already paid for. */
  hidePrice?: boolean;
  /** Map sidebar mode: render a div that calls onSelect on click instead of a Link. */
  onSelect?: () => void;
  selected?: boolean;
}

export default function EventCard({ event, className, cardClassName, onOpen, hideSave, hidePrice, onSelect, selected }: EventCardProps) {
  const [day, month] = formatShortDate(event.date).split(" ");
  const img = event.image;
  const typeLabel = EVENT_TYPE_LABELS[event.type];
  const organiserName = event.organizer ?? event.organiser?.orgName ?? null;

  const card = (
    <div className={cn(
      "h-full flex flex-col bg-dark border rounded-2xl group-hover:-translate-y-1 group-hover:border-primary/40 group-hover:shadow-xl group-hover:shadow-black/50 transition-all duration-300 transform-gpu",
      selected ? "border-primary ring-2 ring-primary" : "border-dark-lighter",
      cardClassName
    )}>

      {/* Image */}
      <div className="relative w-full aspect-video overflow-hidden rounded-t-2xl shrink-0">
        <Image
          src={img}
          alt={event.title}
          fill
          className="pointer-events-none object-cover brightness-[0.55] group-hover:brightness-[0.65] group-hover:scale-105 transition-all duration-700"
          style={event.coverPosition ? { objectPosition: event.coverPosition } : undefined}
          sizes="(max-width: 640px) 100vw, 33vw"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-dark/60 via-transparent to-transparent" />

        {/* Save button */}
        {!hideSave && (
          <div className="absolute top-3 left-3">
            <SaveEventButton eventId={event.id} className="bg-dark-light/80 backdrop-blur-sm hover:bg-dark-light" />
          </div>
        )}

        {/* Date badge */}
        <div className="absolute top-3 right-3 bg-dark-light/90 backdrop-blur-sm rounded-lg px-3 py-2 text-center leading-tight">
          <span className="block font-headline text-[9px] font-bold uppercase tracking-widest text-muted">{month}</span>
          <span className="block font-headline text-xl font-black text-light leading-none mt-0.5">{day}</span>
        </div>
      </div>

      {/* Content — flex column so price anchors to the bottom across cards */}
      <div className="p-4 flex flex-col flex-1 min-h-0">
        <span className="font-headline text-[10px] font-bold uppercase tracking-widest text-primary block mb-1">
          {typeLabel}
        </span>
        <h3 className="font-headline text-lg sm:text-xl font-black italic tracking-tighter text-light group-hover:text-primary transition-colors leading-tight mb-3 line-clamp-2">
          {event.title}
        </h3>

        <div className="space-y-1.5 mb-3">
          <div className="flex items-center gap-2 font-headline text-[10px] font-medium uppercase tracking-widest text-muted">
            <MapPin className="w-3 h-3 text-primary flex-shrink-0" />
            {/* Suburb, city, state — "St Kilda, Melbourne, VIC". The suburb
                lives in the venue, which is the optional field organisers fill
                with "Bondi Beach" or "St Kilda", so it is dropped when blank.
                Matches the label the event form shows on its own map. */}
            <span className="truncate">
              {[event.location, event.city, STATE_LABELS[event.state]].filter(Boolean).join(", ")}
            </span>
            {event.distance && (
              <span data-testid="event-distance" className="ml-auto flex-shrink-0 text-primary font-bold">{event.distance} away</span>
            )}
          </div>
          <div className="flex items-center gap-2 font-headline text-[10px] font-medium uppercase tracking-widest text-muted">
            <Clock className="w-3 h-3 text-primary flex-shrink-0" />
            <span>{formatTime(event.time)}</span>
          </div>
          <div className="flex items-center gap-2 font-headline text-[10px] font-medium uppercase tracking-widest text-muted">
            <Users className="w-3 h-3 text-primary flex-shrink-0" />
            <span>{formatCompetitionFormat(event.format, event.ticketDrops)}</span>
          </div>
        </div>

        {organiserName && (
          <OrganiserCardMeta
            organiserId={event.organiserId}
            name={organiserName}
            logoUrl={event.organiser?.logoUrl}
            rating={event.organiser?.rating}
            nestedInLink
            nameClassName="text-light hover:text-primary"
            className="self-start max-w-full mb-3 bg-dark-lighter border border-dark-lighter rounded-lg pl-1 pr-2.5 py-1"
          />
        )}

        {event.description && (
          <p className="font-headline text-xs text-muted leading-relaxed line-clamp-2 mb-3">
            {stripHtml(event.description)}
          </p>
        )}

        {/* Price and the More info link share the bottom row. The row carries
            the mt-auto so it anchors to the card's foot whether or not either
            half is present.

            In map mode the link stays in the layout at all times and only its
            visibility changes, so selecting a card cannot shift the price by
            even a pixel. */}
        {((event.fromPrice !== null && !hidePrice) || onSelect) && (
          <div className="mt-auto pt-1 flex items-center gap-3">
            {/* A free event says so. "From $0" reads like a placeholder for a
                price that has not been set yet. Matches the wording the event
                page and the listing wizard's preview card already use. */}
            {event.fromPrice !== null && !hidePrice && (
              <span className="font-headline text-sm font-bold">
                {event.fromPrice === 0 ? (
                  <span className="text-primary">Free</span>
                ) : (
                  <>
                    <span className="text-light">From </span>
                    <span className="text-primary">${event.fromPrice}</span>
                  </>
                )}
              </span>
            )}

            {/* In map mode the card selects rather than navigates, so a selected
                card needs its own way through to the event. stopPropagation
                keeps the click off the card's select handler, which would
                otherwise toggle the selection off on the way out. */}
            {onSelect && (
              <Link
                href={`/events/${event.id}`}
                onClick={(e) => e.stopPropagation()}
                data-testid="event-more-info"
                aria-hidden={!selected}
                tabIndex={selected ? undefined : -1}
                className={cn(
                  "ml-auto flex-shrink-0 flex items-center gap-1.5 bg-primary hover:bg-primary-light active:bg-primary-dark text-dark font-headline text-[10px] font-black uppercase tracking-widest rounded-full px-3.5 py-1.5 transition-colors",
                  !selected && "invisible pointer-events-none",
                )}
              >
                More info <ArrowRight className="w-3 h-3" />
              </Link>
            )}
          </div>
        )}
      </div>
    </div>
  );

  if (onSelect) {
    return (
      <div
        onClick={onSelect}
        data-testid="event-card"
        data-event-id={event.id}
        className={cn("group flex flex-col self-stretch cursor-pointer", className)}
        style={{ scrollSnapAlign: "start" }}
      >
        {card}
      </div>
    );
  }

  return (
    <Link
      href={`/events/${event.id}`}
      onClick={onOpen ? (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        onOpen();
      } : undefined}
      data-testid="event-card"
      data-event-id={event.id}
      className={cn(
        "group flex flex-col self-stretch",
        className ?? "flex-shrink-0 w-[280px] sm:w-[340px]"
      )}
      style={{ scrollSnapAlign: "start" }}
    >
      {card}
    </Link>
  );
}
