export function locationErrorMessage(code?: number | null): string {
  switch (code) {
    case 1:
      return "Location access was denied. Allow location access in your browser, or enter a city or suburb instead.";
    case 2:
      return "Your location is unavailable right now. Enter a city or suburb instead.";
    case 3:
      return "Finding your location took too long. Try again, or enter a city or suburb instead.";
    default:
      return "Your browser could not find your location. Enter a city or suburb instead.";
  }
}
