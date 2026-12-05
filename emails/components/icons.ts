export type EmailIcon = 'check' | 'alert' | 'alert-danger' | 'clock' | 'shield'

export function iconUrl(icon: EmailIcon, siteUrl: string): string {
  return `${siteUrl}/email/icons/${icon}.png`
}
