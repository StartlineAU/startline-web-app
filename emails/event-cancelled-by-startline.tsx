import { Shell } from './components/shell'
import { Hero } from './components/hero'
import { DetailCard, type DetailItem } from './components/detail-card'
import { NoteBox } from './components/note-box'
import { CtaButton } from './components/cta-button'

export interface EventCancelledByStartlineEmailProps {
  eventTitle: string
  /** Display-ready, or null when the event has no date. */
  eventDate: string | null
  reason: string | null
  /** What the cancellation does to entries and money, from organiserCancellationEffect. */
  effect: string
  /** e.g. "3 paid, $162.00 in all". Null when nothing was paid. */
  refunds: string | null
  /** Entries released with nothing to refund. 0 hides the row. */
  released: number
  eventUrl: string
  supportEmail: string
}

/**
 * To the organisation: Startline cancelled their event (#636). A required
 * notice, so it is never switched off by the organisation's preferences.
 */
export function EventCancelledByStartlineEmail({
  eventTitle,
  eventDate,
  reason,
  effect,
  refunds,
  released,
  eventUrl,
  supportEmail,
}: EventCancelledByStartlineEmailProps) {
  const items: DetailItem[] = []
  if (eventDate) items.push({ label: 'Event date', value: eventDate })
  if (refunds) items.push({ label: 'Refunds', value: refunds })
  if (released > 0) items.push({ label: 'Free entries released', value: String(released) })

  return (
    <Shell preview={`Startline cancelled ${eventTitle}`} label="Event update">
      <Hero
        eyebrow="Event cancelled by Startline"
        tone="warning"
        title="Your event is cancelled."
        sub={`Startline has cancelled this event. ${effect}`}
      />
      <DetailCard eyebrow="Event" title={eventTitle} items={items} />
      <NoteBox tone="warning" title="Reason" body={reason ?? `No reason was recorded. Contact ${supportEmail} to ask.`} />
      <CtaButton href={eventUrl} label="View event" />
    </Shell>
  )
}

export default EventCancelledByStartlineEmail
