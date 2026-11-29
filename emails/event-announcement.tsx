import { Shell } from './components/shell'
import { Hero } from './components/hero'
import { Prose } from './components/prose'
import { DetailCard, type DetailItem } from './components/detail-card'
import { CtaButton } from './components/cta-button'

export interface EventAnnouncementEmailProps {
  greeting: string
  eventTitle: string
  organiserName: string
  announcementTitle: string
  /** Plain text with one line per paragraph or list item. */
  body: string
  activityUrl: string
}

/**
 * To an athlete entered in the event: the organiser posted an announcement.
 * The same announcement sits on the athlete's ticket in Activity, so the
 * button goes there rather than to the public event page.
 */
export function EventAnnouncementEmail({
  greeting,
  eventTitle,
  organiserName,
  announcementTitle,
  body,
  activityUrl,
}: EventAnnouncementEmailProps) {
  const items: DetailItem[] = [{ label: 'Message', value: body, wide: true }]

  return (
    <Shell preview={`${announcementTitle}: ${eventTitle}`} label="Event announcement">
      <Hero
        eyebrow="Announcement"
        tone="info"
        title="Update from the organiser."
        sub={`${organiserName} posted an announcement for ${eventTitle}.`}
      />
      <Prose>{greeting}</Prose>
      <DetailCard
        eyebrow="Announcement"
        title={announcementTitle}
        subtitle={`${eventTitle} · ${organiserName}`}
        items={items}
        preWrap
      />
      <CtaButton href={activityUrl} label="View your activity" />
      <Prose spaced muted>This announcement is also on your ticket in Activity.</Prose>
    </Shell>
  )
}

export default EventAnnouncementEmail
