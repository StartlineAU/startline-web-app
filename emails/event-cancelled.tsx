import { Shell } from './components/shell'
import { Hero } from './components/hero'
import { DetailCard, type DetailItem } from './components/detail-card'
import { CtaButton } from './components/cta-button'

export interface EventCancelledEmailProps {
  eventTitle: string
  eventDate: string | null
  refundAmount: string | null
  reason: string | null
  reasonFrom?: string
  eventUrl: string
}

export function EventCancelledEmail({
  eventTitle,
  eventDate,
  refundAmount,
  reason,
  reasonFrom = 'the organiser',
  eventUrl,
}: EventCancelledEmailProps) {
  const items: DetailItem[] = []
  if (eventDate) items.push({ label: 'Event date', value: eventDate })
  if (refundAmount) items.push({ label: 'Refund', value: `${refundAmount}, in full` })
  if (reason) items.push({ label: `From ${reasonFrom}`, value: reason, wide: true })

  const sub = refundAmount
    ? `This event will not go ahead. You are being refunded everything you paid, ${refundAmount} including the booking fee, to your original payment method. Allow 5 to 10 business days for it to appear.`
    : 'This event will not go ahead, and your entry has been cancelled.'

  return (
    <Shell preview={`Cancelled: ${eventTitle}`} label="Event update">
      <Hero eyebrow="Event cancelled" tone="warning" title="Event cancelled." sub={sub} />
      <DetailCard eyebrow="Event" title={eventTitle} items={items} preWrap />
      <CtaButton href={eventUrl} label="View cancelled event" />
    </Shell>
  )
}

export default EventCancelledEmail
