import { Shell } from './components/shell'
import { Hero } from './components/hero'
import { DetailCard, type DetailItem } from './components/detail-card'
import { SummaryTable } from './components/summary-table'
import { CtaButton } from './components/cta-button'
import { NoteBox } from './components/note-box'
import { Prose } from './components/prose'
import { colors, SITE_URL } from './components/tokens'
import { Link } from '@react-email/components'

export interface RegistrationConfirmationEmailProps {
  eventId: string
  eventName: string
  eventSeries?: string
  /** Display-ready, e.g. "Sat, 21 Nov 2026". */
  eventDate: string
  /** Display-ready, e.g. "7:00 AM". */
  startTime: string
  category: string
  /** Display-ready, blanks already dropped. */
  location: string
  bib?: string
  /** Team entry, display-ready: "Harbour Hustlers (team of 4)". */
  team?: string
  registrationFee: string
  serviceFee: string
  total: string
  userEmail: string
  /** "Add to calendar" link, when the event has a start instant. */
  calendarUrl?: string | null
  /**
   * "Add to my profile" link (#598): this address may not be the one the
   * athlete signs in to Startline with.
   */
  claimUrl?: string | null
  /**
   * "Request a refund" link for a paid entry. Signed for this entry's
   * address, so it works whichever account the athlete signs in with.
   */
  refundUrl?: string | null
  /** The change-of-mind refund policy as sold, as dated lines. */
  refundPolicyLines?: string[]
  /** What part of each line comes back (lib/refund-itemisation.ts, #492). */
  refundNotes?: { ticket: string | null; fee: string | null; total: string | null }
}

export function RegistrationConfirmationEmail({
  eventId,
  eventName,
  eventSeries,
  eventDate,
  startTime,
  category,
  location,
  bib,
  team,
  registrationFee,
  serviceFee,
  total,
  userEmail,
  calendarUrl,
  claimUrl,
  refundUrl,
  refundPolicyLines,
  refundNotes,
}: RegistrationConfirmationEmailProps) {
  const details: DetailItem[] = [
    { label: 'Date', value: eventDate },
    { label: 'Start time', value: startTime },
    { label: 'Category', value: category },
    ...(team ? [{ label: 'Team', value: team }] : []),
    { label: 'Location', value: location || 'To be confirmed' },
  ]
  if (bib) details.push({ label: 'Bib number', value: `#${bib}` })

  return (
    <Shell
      preview={`You're registered for ${eventName}`}
      label="Registration receipt"
      sentTo={userEmail}
      sentToNote="Keep it handy, you may need it at check-in."
    >
      <Hero
        eyebrow="Registration confirmed"
        title="You're in."
        sub="Your spot is locked in. Here's everything you need for race day."
      />

      <DetailCard eyebrow="Event" title={eventName} subtitle={eventSeries} items={details} />

      <SummaryTable
        title="Payment summary"
        rows={[
          { label: team ? 'Your entry' : 'Ticket', value: registrationFee, note: refundNotes?.ticket },
          { label: 'Booking fee', value: serviceFee, note: refundNotes?.fee },
        ]}
        total={{ label: 'Total paid', value: total, note: refundNotes?.total }}
      />

      <CtaButton
        href={`${SITE_URL}/activity?eventId=${encodeURIComponent(eventId)}`}
        label="View event details"
        secondary={calendarUrl ? { href: calendarUrl, label: 'Add to calendar' } : undefined}
      />

      {claimUrl && (
        <NoteBox
          tone="info"
          title="Show it on your profile"
          body={
            <>
              Sign in to Startline with a different email?{' '}
              <Link href={claimUrl} style={{ color: colors.primary, textDecoration: 'underline' }}>
                Add this race to your profile
              </Link>{' '}
              so it and your results show there.
            </>
          }
        />
      )}

      {refundPolicyLines && refundPolicyLines.length > 0 && (
        <Prose spaced muted>
          {`Refund policy, on the ticket price only: ${refundPolicyLines.join(' ')} The booking fee is not refunded unless the event is cancelled.`}
        </Prose>
      )}

      {refundUrl && (
        <Prose spaced muted>
          Can&apos;t make it?{' '}
          <Link href={refundUrl} style={{ color: colors.primary, textDecoration: 'underline' }}>
            Request a refund
          </Link>
          . Expect a response within 3 business days.
        </Prose>
      )}
    </Shell>
  )
}

export default RegistrationConfirmationEmail
