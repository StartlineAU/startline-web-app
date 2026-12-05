
export const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL ?? 'https://startlineau.com'

export const colors = {
  bg:      '#141414',
  surface: '#1F1F1F',
  well:    '#2A2A2A',
  border:  '#353535',
  text:    '#F5F7FA',
  soft:    '#C9CDD3',
  muted:   '#8A8F98',
  faint:   '#6E737B',
  primary: '#B3E153',
  ink:     '#141414',
} as const

export const status = {
  success: '#B3E153',
  info:    '#60A5FA',
  danger:  '#F87171',
  warning: '#FBBF24',
} as const

export type Tone = keyof typeof status

export const fonts = {
  heading: "'Chakra Petch', Arial, Helvetica, sans-serif",
  body:    "'Inter', Arial, Helvetica, sans-serif",
} as const

export const size = {
  eyebrow: '10px',
  label:   '11px',
  meta:    '12px',
  sm:      '13px',
  body:    '15px',
  md:      '16px',
  lg:      '20px',
  xl:      '24px',
  '2xl':   '30px',
  '4xl':   '52px',
} as const

export const labelStyle: React.CSSProperties = {
  margin: '0',
  fontFamily: fonts.heading,
  fontSize: size.label,
  fontWeight: 700,
  letterSpacing: '0.15em',
  textTransform: 'uppercase',
  color: colors.muted,
  lineHeight: '1.4',
}

export const tableReset: React.CSSProperties = {
  width: '100%',
  borderCollapse: 'separate',
  borderSpacing: '0',
}
