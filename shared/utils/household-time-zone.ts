export const DEFAULT_HOUSEHOLD_TIME_ZONE = "America/New_York";

export interface HouseholdTimeZoneSettings {
  timeZone: string;
  pendingTimeZone?: string | null;
  pendingTimeZoneEffectiveAt?: number | null;
}

export function getEffectiveTimeZone(
  settings: HouseholdTimeZoneSettings | null | undefined,
  at: number,
): string {
  if (
    settings?.pendingTimeZone &&
    settings.pendingTimeZoneEffectiveAt != null &&
    at >= settings.pendingTimeZoneEffectiveAt
  ) {
    return settings.pendingTimeZone;
  }

  return settings?.timeZone ?? DEFAULT_HOUSEHOLD_TIME_ZONE;
}
