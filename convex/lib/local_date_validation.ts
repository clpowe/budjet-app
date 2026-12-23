import {
  getEffectiveTimeZone,
  type HouseholdTimeZoneSettings,
} from "../../shared/utils/household-time-zone";
import { getLocalDateKey, getLocalDayBounds } from "../../shared/utils/local-date";

/**
 * Validates that `localDate` is a real calendar `YYYY-MM-DD` date in the
 * household's effective time zone at `now`, and is not after that local day.
 */
export function assertNotFutureLocalDate(
  household: HouseholdTimeZoneSettings,
  localDate: string,
  now: number,
  futureErrorMessage: string,
): void {
  const timeZone = getEffectiveTimeZone(household, now);
  // Validation only: throws on malformed YYYY-MM-DD, invalid calendar date, or invalid time zone.
  getLocalDayBounds(localDate, timeZone);

  if (localDate > getLocalDateKey(now, timeZone)) {
    throw new Error(futureErrorMessage);
  }
}
