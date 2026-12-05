import { Link } from '@react-email/components'
import { Shell } from './components/shell'
import { Hero } from './components/hero'
import { DetailCard } from './components/detail-card'
import { Prose } from './components/prose'
import { CtaButton } from './components/cta-button'
import { colors } from './components/tokens'

export interface ReviewReminderEmailProps {
  greeting: string
  eventTitle: string
  organiserName: string
  reviewUrl: string
  alertsUrl: string
  sentTo: string
}

/** To the athlete, the morning after their race: review the organiser (#637). */
export function ReviewReminderEmail({
  greeting,
  eventTitle,
  organiserName,
  reviewUrl,
  alertsUrl,
  sentTo,
}: ReviewReminderEmailProps) {
  return (
    <Shell
      preview={`How was ${eventTitle}? Review ${organiserName}`}
      label="Your race"
      sentTo={sentTo}
      sentToNote="You get one of these after each race you enter."
    >
      <Hero
        eyebrow="Race finished"
        title={`How was ${eventTitle}?`}
        sub={`Tell other athletes what racing with ${organiserName} was like.`}
      />
      <Prose>{greeting}</Prose>
      <Prose>
        {`It takes a minute: a star rating and a few words. Athletes read reviews to choose their next event, and ${organiserName} reads them too.`}
      </Prose>
      <DetailCard eyebrow="Organiser" title={organiserName} items={[{ label: 'Event', value: eventTitle }]} />
      <CtaButton href={reviewUrl} label="Leave a review" />
      <Prose muted spaced>
        <Link href={alertsUrl} style={{ color: colors.primary, textDecoration: 'none' }}>
          Turn off review reminders
        </Link>
      </Prose>
    </Shell>
  )
}

export default ReviewReminderEmail
