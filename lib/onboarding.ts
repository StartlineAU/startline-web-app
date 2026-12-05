export function needsProfileOnboarding(user: { dateOfBirth?: string | null }): boolean {
  return !user.dateOfBirth;
}
