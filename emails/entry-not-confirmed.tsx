import { Shell } from './components/shell'
import { Hero } from './components/hero'
import { Prose } from './components/prose'
import { DetailCard } from './components/detail-card'
import { NoteBox } from './components/note-box'
import { CtaButton } from './components/cta-button'

export interface EntryNotConfirmedEmailProps {
  greeting: string
  eventTitle: string
  /** Why the entry was refused, in the athlete's terms, e.g. "This event is full." */
  reason: string
  /**
   * False when the card was only authorised and the hold has been released.
   * True when it had already been charged and is being refunded.
   */
  charged: boolean
  /** Formatted amount, e.g. "$54.95". */
  amount: string
  eventUrl: string
  supportUrl: string
}

export function EntryNotConfirmedEmail({
  greeting,
  eventTitle,
  reason,
  charged,
  amount,
  eventUrl,
  supportUrl,
}: EntryNotConfirmedEmailProps) {
  return (
    <Shell preview={`Your entry for ${eventTitle} wasn't confirmed`} label="Entry update">
      <Hero eyebrow="Entry not confirmed" tone="warning" title="Entry not confirmed." />
      <Prose>{greeting}</Prose>
      <Prose>{`We couldn't confirm your entry for ${eventTitle}, so no place was saved for you.`}</Prose>
      <DetailCard eyebrow="Event" title={eventTitle} items={[{ label: 'Reason', value: reason, wide: true }]} preWrap />
      {charged ? (
        <NoteBox
          tone="info"
          title="Refund on its way"
          body={`${amount} is going back to your original payment method. Allow 5 to 10 business days.`}
        />
      ) : (
        <NoteBox
          tone="info"
          title="You haven't been charged"
          body={`We only placed a hold of ${amount} on your card, and we've released it. Your bank may show it as pending for a few days before it disappears.`}
        />
      )}
      <CtaButton href={eventUrl} label="View event" />
      <Prose spaced muted>{`Need help from Startline? ${supportUrl}`}</Prose>
    </Shell>
  )
}

export default EntryNotConfirmedEmail
