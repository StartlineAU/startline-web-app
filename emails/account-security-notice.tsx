import { Shell } from './components/shell'
import { Hero } from './components/hero'
import { Prose } from './components/prose'

export interface AccountSecurityNoticeEmailProps {
  change: string
  supportEmail: string
}

export function AccountSecurityNoticeEmail({ change, supportEmail }: AccountSecurityNoticeEmailProps) {
  return (
    <Shell preview="A security change was made to your Startline account">
      <Hero
        eyebrow="Account security"
        title="Your account"
        titleAccent="changed."
        sub={change}
      />
      <Prose>If this was you, there is nothing else to do.</Prose>
      <Prose>
        If it was not you, reset your password straight away and email {supportEmail} so we can
        secure your account.
      </Prose>
      <div style={{ height: '24px' }} />
    </Shell>
  )
}

export default AccountSecurityNoticeEmail
