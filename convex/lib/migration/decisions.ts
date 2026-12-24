import { type Doc, type Id } from "../../_generated/dataModel";
import { checkDate } from "../local_date_validation";
import { PAYDAY_KEY_PATTERN } from "../../../shared/utils/paydays";
import { MAX_NOTES_LENGTH, type MigrationDecision } from "./shared";

export function validateDecisionPayload(
  item: Pick<
    Doc<"billMigrationItems">,
    | "sourceKind"
    | "sourceDate"
    | "sourceMonth"
    | "sourceFrequency"
    | "sourceAmountCents"
    | "sourcePaydayFlag"
    | "ambiguityReasons"
  >,
  effectiveDate: string | undefined,
  args: {
    decision: MigrationDecision;
    verifiedStartSlot?: string;
    reimbursement?: boolean;
    matchedSeriesId?: Id<"billPlans">;
    matchedPaydayKey?: string;
    notes?: string;
  },
): void {
  if (args.notes !== undefined && args.notes.length > MAX_NOTES_LENGTH) {
    throw new Error("Notes too long");
  }
  // A stray series reference would be stored and read back as a real match.
  if (args.matchedSeriesId !== undefined && args.decision !== "match_pending_to_series") {
    throw new Error("Only a matched pending entry may reference a series");
  }
  if (
    item.sourceKind === "pending" &&
    args.decision !== "match_pending_to_series" &&
    args.verifiedStartSlot !== undefined
  ) {
    throw new Error("Only a matched pending entry may set an occurrence date");
  }

  if (item.sourceKind === "plan") {
    if (args.decision !== "confirm_start_slot" && args.decision !== "exclude_from_forecast") {
      throw new Error("Invalid review decision for plan");
    }
    if (args.decision === "confirm_start_slot") {
      if (!args.verifiedStartSlot) {
        throw new Error("Verified start slot is required");
      }
      checkDate(args.verifiedStartSlot);
      if (item.sourceDate && args.verifiedStartSlot < item.sourceDate) {
        throw new Error("Verified start slot cannot precede the original plan date");
      }
      // A one-off has no later occurrence, so a later start would silently drop the debt.
      if (
        item.sourceFrequency === "Never" &&
        (item.sourceDate
          ? args.verifiedStartSlot !== item.sourceDate
          : args.verifiedStartSlot.slice(0, 7) !== item.sourceMonth)
      ) {
        throw new Error("A one-off bill can only start on its own date; exclude it instead");
      }
      if (
        args.reimbursement !== undefined &&
        (item.sourceAmountCents <= 0n || item.sourcePaydayFlag)
      ) {
        throw new Error("Only positive non-payday items can be marked as reimbursements");
      }
      if (
        item.ambiguityReasons.includes("implicit_reimbursement") &&
        args.reimbursement === undefined
      ) {
        throw new Error("Specify whether this item is a reimbursement");
      }
    } else if (args.verifiedStartSlot !== undefined) {
      throw new Error("Excluded items must not set a verified start slot");
    }
    return;
  }

  if (item.sourceKind === "pending") {
    if (
      args.decision !== "keep_pending_unmatched" &&
      args.decision !== "match_pending_to_series" &&
      args.decision !== "exclude_from_forecast"
    ) {
      throw new Error("Invalid review decision for pending entry");
    }
    if (args.decision === "match_pending_to_series") {
      if (!args.matchedSeriesId) {
        throw new Error("Matched series is required");
      }
      if (!args.verifiedStartSlot) {
        throw new Error("Verified start slot is required for matched pending entry");
      }
      checkDate(args.verifiedStartSlot);
    }
    return;
  }

  if (item.sourceKind === "payday") {
    if (args.decision !== "exclude_from_forecast" && args.decision !== "confirm_start_slot") {
      throw new Error("Invalid review decision for payday");
    }
    if (args.decision === "confirm_start_slot") {
      if (!args.verifiedStartSlot) {
        throw new Error("Verified start slot is required");
      }
      checkDate(args.verifiedStartSlot);
      if (effectiveDate && args.verifiedStartSlot < effectiveDate) {
        throw new Error("Confirmed payday slot cannot be in the past");
      }
    }
    return;
  }

  if (item.sourceKind === "activity") {
    if (args.decision !== "confirm_payday_link" && args.decision !== "keep_standalone_activity") {
      throw new Error("Invalid review decision for activity entry");
    }
    if (args.decision === "confirm_payday_link") {
      if (!args.matchedPaydayKey || !PAYDAY_KEY_PATTERN.test(args.matchedPaydayKey)) {
        throw new Error("Valid payday key is required");
      }
    }
  }
}

export function isPayloadValidForItem(
  item: Pick<
    Doc<"billMigrationItems">,
    | "sourceKind"
    | "sourceDate"
    | "sourceMonth"
    | "sourceFrequency"
    | "sourceAmountCents"
    | "sourcePaydayFlag"
    | "ambiguityReasons"
  >,
  effectiveDate: string | undefined,
  decision: Doc<"billMigrationReviewDecisions">,
): boolean {
  try {
    validateDecisionPayload(item, effectiveDate, {
      decision: decision.decision,
      verifiedStartSlot: decision.verifiedStartSlot,
      reimbursement: decision.reimbursement,
      matchedSeriesId: decision.matchedSeriesId,
      matchedPaydayKey: decision.matchedPaydayKey,
      notes: decision.notes,
    });
    return true;
  } catch {
    return false;
  }
}
