import { Shell } from './components/shell'
import { Hero } from './components/hero'
import { DetailCard, type DetailItem } from './components/detail-card'
import { NoteBox } from './components/note-box'
import { CtaButton } from './components/cta-button'

export interface EventCancelledByStartlineEmailProps {
  eventTitle: string
  eventDate: string | null
  reason: string | null
  effect: string
  refunds: string | null
  released: number
  eventUrl: string
  supportEmail: string
}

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
