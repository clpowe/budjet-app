import {
  getEffectiveTimeZone,
  type HouseholdTimeZoneSettings,
} from "../../shared/utils/household-time-zone";
import { addLocalDays, getLocalDateKey, getLocalDayBounds } from "../../shared/utils/local-date";

/** The household's current local calendar date. */
export function localToday(household: HouseholdTimeZoneSettings, now = Date.now()): string {
  return getLocalDateKey(now, getEffectiveTimeZone(household, now));
}

/** Throws unless `date` is a real `YYYY-MM-DD` date in the 2000s. */
export function checkDate(date: string): void {
  if (!/^20\d\d-\d\d-\d\d$/.test(date) || addLocalDays(date, 0) !== date) {
    throw new Error("Invalid date");
  }
}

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
