import type { ForecastInput, OccurrenceRef, PendingDebit } from "./bill-forecast";
import type { ForecastItemKind } from "./bill-schedule";
import { LOCAL_DATE_PATTERN } from "./local-date";
import { assertPositiveCents } from "./money-cents";
import { Temporal } from "./temporal";

/** Maximum number of obligations accepted in one atomic `api.bills.resolveObligations` call. */
export const MAX_OBLIGATION_BATCH_SIZE = 50;

export const MAX_REQUEST_ID_LENGTH = 100;

export type ObligationAction = "paid" | "reflected" | "skip";
export type UndoBalanceChoice = "keep" | "reverse";
export type ObligationKey = `${string}:${number}`;
export type ObligationStatus = "overdue" | "due_today" | "upcoming";

/** Matches `protection` in `convex/lib/billWrite.ts`. */
export interface ObligationProtect {
  requestId: string;
  accountVersion: number;
}

/** Matches one item returned by `api.bills.obligations({ today })`. Positive cents magnitude. */
export interface BillObligation<TPlanId extends string = string> {
  planId: TPlanId;
  seriesId: string;
  slot: number;
  revision: number;
  originalDate: string;
  date: string;
  name: string;
  /** Positive integer cents magnitude. */
  amount: bigint;
}

/** Cursor returned by paginated `api.bills.obligations` queries. */
export interface ObligationCursor<TPlanId extends string = string> {
  date: string;
  seriesId: TPlanId;
  slot: number;
  planId: TPlanId;
}

/** Matches the response of `api.bills.obligations({ today })`. */
export interface ObligationsSnapshot<TPlanId extends string = string> {
  items: readonly BillObligation<TPlanId>[];
  incomplete: boolean;
  accountVersion: number;
  next?: ObligationCursor<TPlanId> | null;
}

/** Matches `api.bills.resolveObligations` arguments. */
export interface ResolveObligationsArgs<TPlanId extends string = string> {
  protect: ObligationProtect;
  items: { planId: TPlanId; slot: number; revision: number }[];
  action: ObligationAction;
}

/** Matches the return value of `api.bills.resolveObligations`. */
export interface ResolveObligationsResult<TPlanId extends string = string> {
  status: "resolved" | "conflict";
  conflicts: readonly { planId: TPlanId; slot: number }[];
}

/** Matches `api.bills.undoObligation` arguments. */
export interface UndoObligationArgs<TActivityId extends string = string> {
  protect: ObligationProtect;
  activityId: TActivityId;
  choice?: UndoBalanceChoice;
}

/**
 * Total over a set of obligations that cannot silently present a partial backlog as complete.
 * When `complete` is false, `exactTotal` is `null` and `knownTotal` is a lower bound.
 */
export interface BoundedTotal {
  knownTotal: bigint;
  exactTotal: bigint | null;
  knownCount: number;
  complete: boolean;
}

export interface ObligationBacklog<TPlanId extends string = string> {
  today: string;
  currentMonth: string;
  accountVersion: number;
  incomplete: boolean;
  items: BillObligation<TPlanId>[];
  coveredByPending: BillObligation<TPlanId>[];
  coveredBySettled: BillObligation<TPlanId>[];
  overdue: BillObligation<TPlanId>[];
  priorMonths: BillObligation<TPlanId>[];
  currentMonthOverdue: BillObligation<TPlanId>[];
  dueToday: BillObligation<TPlanId>[];
  upcoming: BillObligation<TPlanId>[];
  totals: {
    all: BoundedTotal;
    overdue: BoundedTotal;
    priorMonths: BoundedTotal;
    currentMonthOverdue: BoundedTotal;
    dueToday: BoundedTotal;
  };
}

/** Minimal scheduled bill shape compatible with `ExpandedOccurrence` and `BillObligation`. */
export interface ScheduledBillOccurrence {
  seriesId: string;
  slot: number;
  originalDate: string;
  date: string;
  /** Positive integer cents magnitude. */
  amount: bigint;
  kind?: ForecastItemKind;
}

export interface MonthScheduleSummary<TPlanId extends string = string> {
  today: string;
  month: string;
  /** Bills scheduled in `month` only; never inflated by prior-month obligations. */
  currentMonthScheduled: {
    items: ScheduledBillOccurrence[];
    total: bigint;
    overdueInMonthTotal: bigint;
    remainingInMonthTotal: bigint;
  };
  /** Unresolved obligations from strictly before `month`, oldest first. */
  priorObligations: {
    items: BillObligation<TPlanId>[];
    total: BoundedTotal;
  };
  /** Combined current-month schedule plus prior obligations (`exactTotal` is null if incomplete). */
  combinedDue: BoundedTotal;
}

export type ObligationChangedField =
  | "planId"
  | "revision"
  | "originalDate"
  | "date"
  | "name"
  | "amount";

export type ObligationConflict<TPlanId extends string = string> =
  | {
      key: ObligationKey;
      kind: "resolved";
      previous: BillObligation<TPlanId>;
    }
  | {
      key: ObligationKey;
      kind: "covered_by_pending";
      previous: BillObligation<TPlanId>;
    }
  | {
      key: ObligationKey;
      kind: "missing_in_incomplete";
      previous: BillObligation<TPlanId>;
    }
  | {
      key: ObligationKey;
      kind: "write_conflict";
      previous: BillObligation<TPlanId>;
    }
  | {
      key: ObligationKey;
      kind: "changed";
      previous: BillObligation<TPlanId>;
      current: BillObligation<TPlanId>;
      changedFields: ObligationChangedField[];
    };

export type ReconfirmReason =
  | "item_resolved"
  | "item_changed"
  | "item_covered_by_pending"
  | "item_missing_in_incomplete"
  | "account_changed"
  | "balance_changed"
  | "write_conflict";

export interface ObligationSelectionState<TPlanId extends string = string> {
  action: ObligationAction;
  maxBatchSize: number;
  accountVersion: number;
  confirmedAccountVersion: number;
  balance?: bigint;
  confirmedBalance?: bigint;
  /** Active selected keys, ordered oldest-first by their current snapshot. */
  selectedKeys: ObligationKey[];
  /** Latest refreshed snapshot for each currently selected key. */
  currentSnapshots: Record<ObligationKey, BillObligation<TPlanId>>;
  /** Baseline snapshot as the user last selected or explicitly reconfirmed each key. */
  confirmedSnapshots: Record<ObligationKey, BillObligation<TPlanId>>;
  conflicts: ObligationConflict<TPlanId>[];
  requiresReconfirm: boolean;
  reconfirmReasons: ReconfirmReason[];
}

export interface SelectionUpdateResult<TPlanId extends string = string> {
  state: ObligationSelectionState<TPlanId>;
  limitReached: boolean;
  truncatedCount: number;
}

export interface ObligationResolutionPreview<TPlanId extends string = string> {
  action: ObligationAction;
  accountVersion: number;
  items: BillObligation<TPlanId>[];
  selectedCount: number;
  /** Positive cents sum of selected obligations. */
  selectedTotal: bigint;
  /** Signed cents applied to the recorded balance (`-selectedTotal` for paid, `0n` for reflected/skip). */
  balanceChange: bigint;
  /** Recorded balance used for the preview, or `null` when unavailable (never assumed zero). */
  currentBalance: bigint | null;
  /** Previewed balance after resolution, or `null` when no recorded balance is available. */
  resultingBalance: bigint | null;
  /** Unpaid forecast reservation removed upon resolution (always positive `selectedTotal`). */
  forecastReservationRemoved: bigint;
  /** Net change to projected close (`0n` for paid, `+selectedTotal` for reflected/skip). */
  projectedBalanceDelta: bigint;
  settledOccurrences: OccurrenceRef[];
  maxBatchSize: number;
  remainingCapacity: number;
  exceedsBatchLimit: boolean;
  overflowCount: number;
  conflicts: ObligationConflict<TPlanId>[];
  requiresReconfirm: boolean;
  reconfirmReasons: ReconfirmReason[];
  canCommit: boolean;
}

export type BuildResolveArgsFailureReason =
  | "empty_selection"
  | "batch_limit_exceeded"
  | "reconfirm_required"
  | "unresolved_conflicts"
  | "missing_balance"
  | "invalid_request_id";

export type BuildResolveArgsResult<TPlanId extends string = string> =
  | { ok: true; args: ResolveObligationsArgs<TPlanId> }
  | { ok: false; reason: BuildResolveArgsFailureReason };

export interface UndoableObligationActivity<TActivityId extends string = string> {
  activityId: TActivityId;
  name: string;
  actionType?: string;
  /** Signed cents impact actually applied to the recorded balance when this entry ran. */
  impact: bigint;
  /** Optional original bill amount for display only; never used to compute balance reversal. */
  faceAmount?: bigint;
  /** Account version produced by this activity entry. */
  accountVersion: number;
  recordedAt?: number;
  /** Effective due date of the occurrence to restore (`""` or omitted for undated bills). */
  dueDate?: string;
  /** Original scheduled date of the occurrence to restore (`""` or omitted for undated bills). */
  originalDate?: string;
  seriesId?: string;
  slot?: number;
  /** True when this activity has already been reversed/undone. */
  alreadyReversed?: boolean;
}

export interface ReconciliationCheckpoint {
  activityId: string;
  date: string;
  previous: bigint;
  balance: bigint;
  accountVersion: number;
  recordedAt?: number;
  /** Reversed manual corrections do not count as active checkpoints. */
  removed?: boolean;
}

export interface UndoChoicePreview {
  choice: UndoBalanceChoice;
  balanceChange: bigint;
  resultingBalance: bigint;
  restoresOutstanding: boolean;
}

export interface ObligationUndoPreview<TActivityId extends string = string> {
  activityId: TActivityId;
  name: string;
  appliedImpact: bigint;
  isZeroImpact: boolean;
  hasLaterCheckpoint: boolean;
  laterCheckpoints: ReconciliationCheckpoint[];
  latestCheckpoint: ReconciliationCheckpoint | null;
  requiresCheckpointChoice: boolean;
  selectedChoice: UndoBalanceChoice | null;
  /** Present only when a non-zero action crosses an active later checkpoint. */
  choices: {
    keep: UndoChoicePreview;
    reverse: UndoChoicePreview;
  } | null;
  currentBalance: bigint;
  /** Previewed balance change, or `null` while a checkpoint choice is still required. */
  balanceChange: bigint | null;
  /** Previewed resulting balance, or `null` while a checkpoint choice is still required. */
  resultingBalance: bigint | null;
  restoredDate: string | null;
  restoredOriginalDate: string | null;
  restoredOccurrence: OccurrenceRef | null;
  alreadyReversed: boolean;
  canCommit: boolean;
}

export type BuildUndoArgsFailureReason =
  | "already_reversed"
  | "checkpoint_choice_required"
  | "checkpoint_choice_not_applicable"
  | "invalid_request_id"
  | "invalid_account_version";

export type BuildUndoArgsResult<TActivityId extends string = string> =
  | { ok: true; args: UndoObligationArgs<TActivityId> }
  | { ok: false; reason: BuildUndoArgsFailureReason };

function assertLocalDate(value: string, label: string): void {
  if (!LOCAL_DATE_PATTERN.test(value)) {
    throw new Error(`${label} must use YYYY-MM-DD format`);
  }
  try {
    Temporal.PlainDate.from(value, { overflow: "reject" });
  } catch {
    throw new Error(`${label} is invalid`);
  }
}

function optionalLocalDate(value: string | undefined, label: string): string | null {
  if (value === undefined || value === "") return null;
  assertLocalDate(value, label);
  return value;
}

function assertYearMonth(value: string, label: string): void {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
    throw new Error(`${label} must use YYYY-MM format`);
  }
}

function assertNonNegativeInt(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative integer`);
  }
}

function assertMaxBatchSize(maxBatchSize: number): void {
  if (
    !Number.isSafeInteger(maxBatchSize) ||
    maxBatchSize < 1 ||
    maxBatchSize > MAX_OBLIGATION_BATCH_SIZE
  ) {
    throw new RangeError(
      `maxBatchSize must be an integer between 1 and ${MAX_OBLIGATION_BATCH_SIZE}`,
    );
  }
}

function isValidRequestId(requestId: string): boolean {
  return requestId.trim().length > 0 && requestId.length <= MAX_REQUEST_ID_LENGTH;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function validateObligation<TPlanId extends string>(item: BillObligation<TPlanId>): void {
  if (item.planId.trim().length === 0) {
    throw new Error("Obligation planId must not be empty");
  }
  if (item.seriesId.trim().length === 0) {
    throw new Error("Obligation seriesId must not be empty");
  }
  assertNonNegativeInt(item.slot, "Obligation slot");
  assertNonNegativeInt(item.revision, "Obligation revision");
  assertLocalDate(item.originalDate, "Obligation originalDate");
  assertLocalDate(item.date, "Obligation date");
  assertPositiveCents(item.amount, "Obligation amount");
}

function indexObligations<TPlanId extends string>(
  items: readonly BillObligation<TPlanId>[],
): Map<ObligationKey, BillObligation<TPlanId>> {
  const byKey = new Map<ObligationKey, BillObligation<TPlanId>>();
  for (const item of items) {
    validateObligation(item);
    const key = obligationKey(item);
    if (byKey.has(key)) {
      throw new Error(`Duplicate obligation key: ${key}`);
    }
    byKey.set(key, item);
  }
  return byKey;
}

function makeBoundedTotal(items: readonly { amount: bigint }[], complete: boolean): BoundedTotal {
  const knownTotal = items.reduce((sum, item) => sum + item.amount, 0n);
  return {
    knownTotal,
    exactTotal: complete ? knownTotal : null,
    knownCount: items.length,
    complete,
  };
}

/** Stable occurrence identity independent of editable date, amount, or name. */
export function obligationKey(item: Pick<BillObligation, "seriesId" | "slot">): ObligationKey {
  if (item.seriesId.trim().length === 0) {
    throw new Error("Obligation seriesId must not be empty");
  }
  assertNonNegativeInt(item.slot, "Obligation slot");
  return `${item.seriesId}:${item.slot}`;
}

/** Converts an obligation to a forecast `OccurrenceRef`. */
export function toOccurrenceRef(item: Pick<BillObligation, "seriesId" | "slot">): OccurrenceRef {
  obligationKey(item);
  return { seriesId: item.seriesId, slot: item.slot };
}

/** A bill becomes overdue the day after its due date in the household's effective time zone. */
export function classifyObligationDueStatus(
  item: Pick<BillObligation, "date">,
  today: string,
): ObligationStatus {
  assertLocalDate(item.date, "Obligation date");
  assertLocalDate(today, "Today");
  if (item.date < today) return "overdue";
  if (item.date === today) return "due_today";
  return "upcoming";
}

/** True only when `item.date` is strictly before the household's local `today`. */
export function isObligationOverdue(item: Pick<BillObligation, "date">, today: string): boolean {
  return classifyObligationDueStatus(item, today) === "overdue";
}

/** Deterministic oldest-first ordering across month and year boundaries. */
export function compareObligations(
  a: Pick<BillObligation, "date" | "originalDate" | "seriesId" | "slot"> & { planId?: string },
  b: Pick<BillObligation, "date" | "originalDate" | "seriesId" | "slot"> & { planId?: string },
): number {
  return (
    compareStrings(a.date, b.date) ||
    compareStrings(a.originalDate, b.originalDate) ||
    compareStrings(a.seriesId, b.seriesId) ||
    a.slot - b.slot ||
    compareStrings(a.planId ?? "", b.planId ?? "")
  );
}

/** Returns a new array of obligations sorted oldest-first. */
export function sortObligationsOldestFirst<
  T extends Pick<BillObligation, "date" | "originalDate" | "seriesId" | "slot"> & {
    planId?: string;
  },
>(items: readonly T[]): T[] {
  return [...items].sort(compareObligations);
}

/**
 * Excludes obligations already matched by a pending payment or settled reference so an occurrence
 * cannot be reserved or resolved twice.
 */
export function excludeCoveredObligations<T extends Pick<BillObligation, "seriesId" | "slot">>(
  items: readonly T[],
  options: {
    pending?: readonly PendingDebit[];
    settled?: readonly OccurrenceRef[];
  } = {},
): { active: T[]; coveredByPending: T[]; coveredBySettled: T[] } {
  const pendingKeys = new Set<ObligationKey>();
  for (const debit of options.pending ?? []) {
    if (debit.occurrence) {
      pendingKeys.add(obligationKey(debit.occurrence));
    }
  }
  const settledKeys = new Set<ObligationKey>(
    (options.settled ?? []).map((ref) => obligationKey(ref)),
  );

  const active: T[] = [];
  const coveredByPending: T[] = [];
  const coveredBySettled: T[] = [];

  for (const item of items) {
    const key = obligationKey(item);
    if (pendingKeys.has(key)) {
      coveredByPending.push(item);
    } else if (settledKeys.has(key)) {
      coveredBySettled.push(item);
    } else {
      active.push(item);
    }
  }

  return { active, coveredByPending, coveredBySettled };
}

/**
 * Builds an oldest-first backlog view from `api.bills.obligations({ today })`, separating
 * prior-month obligations from current-month overdue bills and preserving incomplete bounds.
 */
export function buildObligationBacklog<TPlanId extends string = string>(
  snapshot: ObligationsSnapshot<TPlanId>,
  options: {
    today: string;
    pending?: readonly PendingDebit[];
    settled?: readonly OccurrenceRef[];
  },
): ObligationBacklog<TPlanId> {
  assertLocalDate(options.today, "Today");
  assertNonNegativeInt(snapshot.accountVersion, "Account version");
  indexObligations(snapshot.items);

  const sorted = sortObligationsOldestFirst(snapshot.items);
  const { active, coveredByPending, coveredBySettled } = excludeCoveredObligations(sorted, {
    pending: options.pending,
    settled: options.settled,
  });

  const currentMonth = options.today.slice(0, 7);
  const currentMonthStart = `${currentMonth}-01`;
  const complete = !snapshot.incomplete;

  const overdue: BillObligation<TPlanId>[] = [];
  const priorMonths: BillObligation<TPlanId>[] = [];
  const currentMonthOverdue: BillObligation<TPlanId>[] = [];
  const dueToday: BillObligation<TPlanId>[] = [];
  const upcoming: BillObligation<TPlanId>[] = [];

  for (const item of active) {
    const status = classifyObligationDueStatus(item, options.today);
    if (status === "overdue") {
      overdue.push(item);
      if (item.date < currentMonthStart) priorMonths.push(item);
      else currentMonthOverdue.push(item);
    } else if (status === "due_today") {
      dueToday.push(item);
    } else {
      upcoming.push(item);
    }
  }

  return {
    today: options.today,
    currentMonth,
    accountVersion: snapshot.accountVersion,
    incomplete: snapshot.incomplete,
    items: active,
    coveredByPending,
    coveredBySettled,
    overdue,
    priorMonths,
    currentMonthOverdue,
    dueToday,
    upcoming,
    totals: {
      all: makeBoundedTotal(active, complete),
      overdue: makeBoundedTotal(overdue, complete),
      priorMonths: makeBoundedTotal(priorMonths, complete),
      currentMonthOverdue: makeBoundedTotal(currentMonthOverdue, complete),
      dueToday: makeBoundedTotal(dueToday, complete),
    },
  };
}

/**
 * Separates a month's scheduled bill total from prior-month carried-forward obligations.
 * Never inflates `currentMonthScheduled.total` with prior-month backlog items, never double-counts
 * pending-covered occurrences, and never presents an incomplete prior backlog as exact.
 */
export function summarizeMonthScheduleVsPrior<TPlanId extends string = string>(input: {
  today: string;
  month?: string;
  backlog: ObligationsSnapshot<TPlanId>;
  scheduledOccurrences: readonly ScheduledBillOccurrence[];
  pending?: readonly PendingDebit[];
  settled?: readonly OccurrenceRef[];
}): MonthScheduleSummary<TPlanId> {
  assertLocalDate(input.today, "Today");
  const month = input.month ?? input.today.slice(0, 7);
  assertYearMonth(month, "Month");
  const monthStart = `${month}-01`;

  const backlogView = buildObligationBacklog(input.backlog, {
    today: input.today,
    pending: input.pending,
    settled: input.settled,
  });

  const priorItems = backlogView.items.filter((item) => item.date < monthStart);
  const priorTotal = makeBoundedTotal(priorItems, !input.backlog.incomplete);

  const monthByKey = new Map<ObligationKey, ScheduledBillOccurrence>();
  const billOccurrences = input.scheduledOccurrences.filter((item) => item.kind !== "income");
  const { active: activeScheduled } = excludeCoveredObligations(billOccurrences, {
    pending: input.pending,
    settled: input.settled,
  });

  for (const occurrence of activeScheduled) {
    assertLocalDate(occurrence.date, "Scheduled occurrence date");
    assertLocalDate(occurrence.originalDate, "Scheduled occurrence originalDate");
    assertPositiveCents(occurrence.amount, "Scheduled occurrence amount");
    if (occurrence.date.slice(0, 7) !== month) continue;
    const key = obligationKey(occurrence);
    if (!monthByKey.has(key)) {
      monthByKey.set(key, occurrence);
    }
  }

  for (const item of backlogView.items) {
    if (item.date.slice(0, 7) !== month) continue;
    const key = obligationKey(item);
    if (!monthByKey.has(key)) {
      monthByKey.set(key, {
        seriesId: item.seriesId,
        slot: item.slot,
        originalDate: item.originalDate,
        date: item.date,
        amount: item.amount,
        kind: "bill",
      });
    }
  }

  const currentMonthItems = sortObligationsOldestFirst([...monthByKey.values()]);
  let total = 0n;
  let overdueInMonthTotal = 0n;
  let remainingInMonthTotal = 0n;
  for (const item of currentMonthItems) {
    total += item.amount;
    if (item.date < input.today) overdueInMonthTotal += item.amount;
    else remainingInMonthTotal += item.amount;
  }

  const combinedKnownTotal = total + priorTotal.knownTotal;
  const combinedComplete = priorTotal.complete;

  return {
    today: input.today,
    month,
    currentMonthScheduled: {
      items: currentMonthItems,
      total,
      overdueInMonthTotal,
      remainingInMonthTotal,
    },
    priorObligations: {
      items: priorItems,
      total: priorTotal,
    },
    combinedDue: {
      knownTotal: combinedKnownTotal,
      exactTotal: combinedComplete ? combinedKnownTotal : null,
      knownCount: currentMonthItems.length + priorItems.length,
      complete: combinedComplete,
    },
  };
}

/** Slices the oldest obligations up to `maxBatchSize` (at most `MAX_OBLIGATION_BATCH_SIZE`). */
export function takeBoundedObligations<
  T extends Pick<BillObligation, "date" | "originalDate" | "seriesId" | "slot"> & {
    planId?: string;
  },
>(
  items: readonly T[],
  maxBatchSize = MAX_OBLIGATION_BATCH_SIZE,
): { batch: T[]; remaining: T[]; totalCount: number; truncated: boolean } {
  assertMaxBatchSize(maxBatchSize);
  const sorted = sortObligationsOldestFirst(items);
  return {
    batch: sorted.slice(0, maxBatchSize),
    remaining: sorted.slice(maxBatchSize),
    totalCount: sorted.length,
    truncated: sorted.length > maxBatchSize,
  };
}

/** Signed cents impact on the recorded balance for a resolution action over positive bill amounts. */
export function resolutionBalanceImpact(
  items: readonly Pick<BillObligation, "amount">[],
  action: ObligationAction,
): bigint {
  let total = 0n;
  for (const item of items) {
    assertPositiveCents(item.amount, "Obligation amount");
    total += item.amount;
  }
  return action === "paid" ? -total : 0n;
}

function diffObligationFields<TPlanId extends string>(
  previous: BillObligation<TPlanId>,
  current: BillObligation<TPlanId>,
): ObligationChangedField[] {
  const changed: ObligationChangedField[] = [];
  if (previous.planId !== current.planId) changed.push("planId");
  if (previous.revision !== current.revision) changed.push("revision");
  if (previous.originalDate !== current.originalDate) changed.push("originalDate");
  if (previous.date !== current.date) changed.push("date");
  if (previous.name !== current.name) changed.push("name");
  if (previous.amount !== current.amount) changed.push("amount");
  return changed;
}

function sortKeysBySnapshot<TPlanId extends string>(
  keys: Iterable<ObligationKey>,
  snapshots: Record<ObligationKey, BillObligation<TPlanId>>,
): ObligationKey[] {
  return [...keys].sort((a, b) => compareObligations(snapshots[a]!, snapshots[b]!));
}

function appendUniqueReason(reasons: ReconfirmReason[], reason: ReconfirmReason): void {
  if (!reasons.includes(reason)) reasons.push(reason);
}

/** Creates an initial selection state bound to the snapshot's `accountVersion`. */
export function createObligationSelection<TPlanId extends string = string>(
  snapshot: ObligationsSnapshot<TPlanId>,
  options: {
    action?: ObligationAction;
    balance?: bigint;
    initialKeys?: readonly ObligationKey[];
    maxBatchSize?: number;
  } = {},
): ObligationSelectionState<TPlanId> {
  assertNonNegativeInt(snapshot.accountVersion, "Account version");
  const maxBatchSize = options.maxBatchSize ?? MAX_OBLIGATION_BATCH_SIZE;
  assertMaxBatchSize(maxBatchSize);
  const byKey = indexObligations(snapshot.items);

  const uniqueInitial = [...new Set(options.initialKeys ?? [])];
  if (uniqueInitial.length > maxBatchSize) {
    throw new RangeError(`Cannot select more than ${maxBatchSize} obligations in one batch`);
  }

  const currentSnapshots: Record<ObligationKey, BillObligation<TPlanId>> = {};
  const confirmedSnapshots: Record<ObligationKey, BillObligation<TPlanId>> = {};
  const selectedKeys: ObligationKey[] = [];

  for (const key of uniqueInitial) {
    const item = byKey.get(key);
    if (!item) {
      throw new Error(`Obligation not found in snapshot: ${key}`);
    }
    currentSnapshots[key] = item;
    confirmedSnapshots[key] = item;
    selectedKeys.push(key);
  }

  return {
    action: options.action ?? "paid",
    maxBatchSize,
    accountVersion: snapshot.accountVersion,
    confirmedAccountVersion: snapshot.accountVersion,
    balance: options.balance,
    confirmedBalance: options.balance,
    selectedKeys: sortKeysBySnapshot(selectedKeys, currentSnapshots),
    currentSnapshots,
    confirmedSnapshots,
    conflicts: [],
    requiresReconfirm: false,
    reconfirmReasons: [],
  };
}

/**
 * Toggles one obligation in the selection, enforcing `maxBatchSize` (default 50).
 * Reconciles first if `snapshot` is at a newer `accountVersion` so mixed versions cannot occur.
 */
export function toggleObligationSelection<TPlanId extends string = string>(
  state: ObligationSelectionState<TPlanId>,
  snapshot: ObligationsSnapshot<TPlanId>,
  key: ObligationKey,
  options: { nextBalance?: bigint; pending?: readonly PendingDebit[] } = {},
): SelectionUpdateResult<TPlanId> {
  const base =
    snapshot.accountVersion !== state.accountVersion ||
    (options.nextBalance !== undefined && options.nextBalance !== state.balance)
      ? reconcileObligationSelection(state, snapshot, {
          nextBalance: options.nextBalance,
          pending: options.pending,
        })
      : state;

  const byKey = indexObligations(snapshot.items);
  const currentSnapshots = { ...base.currentSnapshots };
  const confirmedSnapshots = { ...base.confirmedSnapshots };
  const keySet = new Set(base.selectedKeys);

  if (keySet.has(key)) {
    keySet.delete(key);
    delete currentSnapshots[key];
    delete confirmedSnapshots[key];
    return {
      state: {
        ...base,
        selectedKeys: sortKeysBySnapshot(keySet, currentSnapshots),
        currentSnapshots,
        confirmedSnapshots,
      },
      limitReached: false,
      truncatedCount: 0,
    };
  }

  const item = byKey.get(key);
  if (!item) {
    return { state: base, limitReached: false, truncatedCount: 0 };
  }

  const coveredByPending = (options.pending ?? []).some(
    (debit) => debit.occurrence !== undefined && obligationKey(debit.occurrence) === key,
  );
  if (coveredByPending) {
    return { state: base, limitReached: false, truncatedCount: 0 };
  }

  if (keySet.size >= base.maxBatchSize) {
    return { state: base, limitReached: true, truncatedCount: 1 };
  }

  keySet.add(key);
  currentSnapshots[key] = item;
  confirmedSnapshots[key] = item;

  return {
    state: {
      ...base,
      selectedKeys: sortKeysBySnapshot(keySet, currentSnapshots),
      currentSnapshots,
      confirmedSnapshots,
    },
    limitReached: false,
    truncatedCount: 0,
  };
}

/**
 * Selects up to `count` (capped by `maxBatchSize`, default 50) oldest obligations from `snapshot`.
 * Reports how many eligible obligations remained unselected due to the batch limit.
 */
export function selectOldestObligations<TPlanId extends string = string>(
  state: ObligationSelectionState<TPlanId>,
  snapshot: ObligationsSnapshot<TPlanId>,
  options: {
    count?: number;
    predicate?: (item: BillObligation<TPlanId>) => boolean;
    nextBalance?: bigint;
    pending?: readonly PendingDebit[];
  } = {},
): SelectionUpdateResult<TPlanId> {
  const base =
    snapshot.accountVersion !== state.accountVersion ||
    (options.nextBalance !== undefined && options.nextBalance !== state.balance)
      ? reconcileObligationSelection(state, snapshot, {
          nextBalance: options.nextBalance,
          pending: options.pending,
        })
      : state;

  indexObligations(snapshot.items);
  const { active } = excludeCoveredObligations(sortObligationsOldestFirst(snapshot.items), {
    pending: options.pending,
  });
  const eligible = options.predicate ? active.filter(options.predicate) : active;
  const requested = options.count ?? base.maxBatchSize;
  assertNonNegativeInt(requested, "Selection count");
  const cap = Math.min(requested, base.maxBatchSize);

  const chosen = eligible.slice(0, cap);
  const currentSnapshots: Record<ObligationKey, BillObligation<TPlanId>> = {};
  const confirmedSnapshots: Record<ObligationKey, BillObligation<TPlanId>> = {};
  const selectedKeys: ObligationKey[] = [];

  for (const item of chosen) {
    const key = obligationKey(item);
    currentSnapshots[key] = item;
    // Preserve prior confirmed snapshot if already selected so unacknowledged diffs stay visible.
    confirmedSnapshots[key] = base.confirmedSnapshots[key] ?? item;
    selectedKeys.push(key);
  }

  const truncatedCount = Math.max(0, eligible.length - chosen.length);
  return {
    state: {
      ...base,
      selectedKeys,
      currentSnapshots,
      confirmedSnapshots,
    },
    limitReached: eligible.length > base.maxBatchSize,
    truncatedCount,
  };
}

/** Clears all selected obligations and resets conflict/reconfirm state. */
export function clearObligationSelection<TPlanId extends string = string>(
  state: ObligationSelectionState<TPlanId>,
): ObligationSelectionState<TPlanId> {
  return {
    ...state,
    confirmedAccountVersion: state.accountVersion,
    confirmedBalance: state.balance,
    selectedKeys: [],
    currentSnapshots: {},
    confirmedSnapshots: {},
    conflicts: [],
    requiresReconfirm: false,
    reconfirmReasons: [],
  };
}

/** Switches the resolution action while keeping selections and any pending reconfirmation intact. */
export function setObligationAction<TPlanId extends string = string>(
  state: ObligationSelectionState<TPlanId>,
  action: ObligationAction,
): ObligationSelectionState<TPlanId> {
  return { ...state, action };
}

/**
 * Flags a `resolveObligations` conflict response immediately (before the refreshed snapshot arrives),
 * preserving all current selections and blocking re-submission until refreshed and reconfirmed.
 */
export function markObligationWriteConflict<TPlanId extends string = string>(
  state: ObligationSelectionState<TPlanId>,
  serverConflicts: readonly { planId: TPlanId; slot: number }[] = [],
): ObligationSelectionState<TPlanId> {
  const conflictRefs = new Set(serverConflicts.map((ref) => `${ref.planId}:${ref.slot}`));
  const conflictsByKey = new Map<ObligationKey, ObligationConflict<TPlanId>>();
  for (const existing of state.conflicts) {
    conflictsByKey.set(existing.key, existing);
  }
  for (const key of state.selectedKeys) {
    const item = state.currentSnapshots[key];
    if (!item) continue;
    if (conflictRefs.has(`${item.planId}:${item.slot}`) && !conflictsByKey.has(key)) {
      conflictsByKey.set(key, {
        key,
        kind: "write_conflict",
        previous: state.confirmedSnapshots[key] ?? item,
      });
    }
  }
  const reconfirmReasons: ReconfirmReason[] = [...state.reconfirmReasons];
  appendUniqueReason(reconfirmReasons, "write_conflict");
  return {
    ...state,
    conflicts: [...conflictsByKey.values()].sort((a, b) =>
      compareObligations(a.previous, b.previous),
    ),
    requiresReconfirm: true,
    reconfirmReasons,
  };
}

/**
 * Reconciles existing selections against a refreshed `ObligationsSnapshot`.
 *
 * - Preserves selections for obligations that still exist, updating them to the refreshed revision/fields.
 * - Invalidates `balance` to unknown (`undefined`) when `accountVersion` changes without an explicit
 *   `options.nextBalance`, preventing stale balances from carrying across account versions.
 * - Flags removed, pending-covered, incomplete-missing, and changed obligations in `conflicts`.
 * - Preserves earlier unacknowledged conflicts across back-to-back refreshes.
 * - Requires explicit reconfirmation via `reconfirmObligationSelection` whenever any selected item
 *   changed/disappeared, `accountVersion` or `balance` moved while items were selected, or
 *   `afterWriteConflict` is set.
 */
export function reconcileObligationSelection<TPlanId extends string = string>(
  state: ObligationSelectionState<TPlanId>,
  nextSnapshot: ObligationsSnapshot<TPlanId>,
  options: {
    nextBalance?: bigint;
    pending?: readonly PendingDebit[];
    afterWriteConflict?: boolean;
    serverConflicts?: readonly { planId: TPlanId; slot: number }[];
  } = {},
): ObligationSelectionState<TPlanId> {
  assertNonNegativeInt(nextSnapshot.accountVersion, "Account version");
  const byKey = indexObligations(nextSnapshot.items);
  const pendingKeys = new Set<ObligationKey>();
  for (const debit of options.pending ?? []) {
    if (debit.occurrence) {
      pendingKeys.add(obligationKey(debit.occurrence));
    }
  }
  const hasServerConflicts = (options.serverConflicts?.length ?? 0) > 0;
  const afterWriteConflict = options.afterWriteConflict === true || hasServerConflicts;

  const snapshotVersionChanged = nextSnapshot.accountVersion !== state.accountVersion;
  const nextBalance =
    options.nextBalance !== undefined
      ? options.nextBalance
      : snapshotVersionChanged
        ? undefined
        : state.balance;
  const hadSelection = state.selectedKeys.length > 0;
  const versionChanged = nextSnapshot.accountVersion !== state.confirmedAccountVersion;
  const balanceChanged = nextBalance !== undefined && nextBalance !== state.confirmedBalance;

  const preservedKeys: ObligationKey[] = [];
  const nextCurrentSnapshots: Record<ObligationKey, BillObligation<TPlanId>> = {};
  const nextConfirmedSnapshots: Record<ObligationKey, BillObligation<TPlanId>> = {};

  // Keep prior removal conflicts until the user explicitly acknowledges/reconfirms.
  const conflictsByKey = new Map<ObligationKey, ObligationConflict<TPlanId>>();
  for (const existing of state.conflicts) {
    if (existing.kind !== "changed" && existing.kind !== "write_conflict") {
      conflictsByKey.set(existing.key, existing);
    }
  }

  const reconfirmReasons: ReconfirmReason[] = [...state.reconfirmReasons];

  for (const key of state.selectedKeys) {
    const baseline = state.confirmedSnapshots[key] ?? state.currentSnapshots[key]!;
    const latest = byKey.get(key);

    if (pendingKeys.has(key)) {
      conflictsByKey.set(key, {
        key,
        kind: "covered_by_pending",
        previous: baseline,
      });
      appendUniqueReason(reconfirmReasons, "item_covered_by_pending");
      continue;
    }

    if (!latest) {
      if (nextSnapshot.incomplete) {
        conflictsByKey.set(key, {
          key,
          kind: "missing_in_incomplete",
          previous: baseline,
        });
        appendUniqueReason(reconfirmReasons, "item_missing_in_incomplete");
      } else {
        conflictsByKey.set(key, {
          key,
          kind: "resolved",
          previous: baseline,
        });
        appendUniqueReason(reconfirmReasons, "item_resolved");
      }
      continue;
    }

    preservedKeys.push(key);
    nextCurrentSnapshots[key] = latest;
    nextConfirmedSnapshots[key] = baseline;

    const changedFields = diffObligationFields(baseline, latest);
    if (changedFields.length > 0) {
      conflictsByKey.set(key, {
        key,
        kind: "changed",
        previous: baseline,
        current: latest,
        changedFields,
      });
      appendUniqueReason(reconfirmReasons, "item_changed");
    } else {
      conflictsByKey.delete(key);
    }
  }

  const conflicts = [...conflictsByKey.values()].sort((a, b) =>
    compareObligations(a.previous, b.previous),
  );

  if (hadSelection && versionChanged) {
    appendUniqueReason(reconfirmReasons, "account_changed");
  }
  if (hadSelection && balanceChanged) {
    appendUniqueReason(reconfirmReasons, "balance_changed");
  }
  if (afterWriteConflict) {
    appendUniqueReason(reconfirmReasons, "write_conflict");
  }

  const requiresReconfirm =
    state.requiresReconfirm ||
    conflicts.length > 0 ||
    afterWriteConflict ||
    (hadSelection && (versionChanged || balanceChanged));

  return {
    ...state,
    accountVersion: nextSnapshot.accountVersion,
    confirmedAccountVersion: requiresReconfirm
      ? state.confirmedAccountVersion
      : nextSnapshot.accountVersion,
    balance: nextBalance,
    confirmedBalance: requiresReconfirm ? state.confirmedBalance : nextBalance,
    selectedKeys: sortKeysBySnapshot(preservedKeys, nextCurrentSnapshots),
    currentSnapshots: nextCurrentSnapshots,
    confirmedSnapshots: nextConfirmedSnapshots,
    conflicts,
    requiresReconfirm,
    reconfirmReasons,
  };
}

/**
 * Explicitly acknowledges refreshed conflicts/versions so the remaining preserved selection
 * can be committed at the refreshed `accountVersion` and item revisions.
 */
export function reconfirmObligationSelection<TPlanId extends string = string>(
  state: ObligationSelectionState<TPlanId>,
): ObligationSelectionState<TPlanId> {
  const confirmedSnapshots: Record<ObligationKey, BillObligation<TPlanId>> = {};
  for (const key of state.selectedKeys) {
    confirmedSnapshots[key] = state.currentSnapshots[key]!;
  }
  return {
    ...state,
    confirmedAccountVersion: state.accountVersion,
    confirmedBalance: state.balance,
    confirmedSnapshots,
    conflicts: [],
    requiresReconfirm: false,
    reconfirmReasons: [],
  };
}

/**
 * Computes a bounded resolution preview (count, total, balance delta, resulting balance, forecast effect).
 * Never substitutes `0n` for a missing recorded balance; leaves balances `null` and disables commit instead.
 */
export function previewObligationResolution<TPlanId extends string = string>(
  state: ObligationSelectionState<TPlanId>,
  options: { currentBalance?: bigint } = {},
): ObligationResolutionPreview<TPlanId> {
  const currentBalance = options.currentBalance ?? state.balance ?? null;
  const items = sortObligationsOldestFirst(
    state.selectedKeys.map((key) => state.currentSnapshots[key]!),
  );
  const selectedCount = items.length;
  const selectedTotal = items.reduce((sum, item) => sum + item.amount, 0n);
  const balanceChange = resolutionBalanceImpact(items, state.action);
  const resultingBalance = currentBalance === null ? null : currentBalance + balanceChange;
  const forecastReservationRemoved = selectedTotal;
  const projectedBalanceDelta = state.action === "paid" ? 0n : selectedTotal;
  const exceedsBatchLimit = selectedCount > state.maxBatchSize;
  const overflowCount = Math.max(0, selectedCount - state.maxBatchSize);
  const remainingCapacity = Math.max(0, state.maxBatchSize - selectedCount);

  return {
    action: state.action,
    accountVersion: state.accountVersion,
    items,
    selectedCount,
    selectedTotal,
    balanceChange,
    currentBalance,
    resultingBalance,
    forecastReservationRemoved,
    projectedBalanceDelta,
    settledOccurrences: items.map(toOccurrenceRef),
    maxBatchSize: state.maxBatchSize,
    remainingCapacity,
    exceedsBatchLimit,
    overflowCount,
    conflicts: state.conflicts,
    requiresReconfirm: state.requiresReconfirm,
    reconfirmReasons: state.reconfirmReasons,
    canCommit:
      currentBalance !== null &&
      selectedCount > 0 &&
      !exceedsBatchLimit &&
      !state.requiresReconfirm &&
      state.conflicts.length === 0,
  };
}

/**
 * Builds the exact `api.bills.resolveObligations` payload once selection is non-empty,
 * has a recorded balance, is within the 50-item batch limit, conflict-free, and explicitly
 * reconfirmed if refreshed.
 */
export function buildResolveObligationsArgs<TPlanId extends string = string>(
  state: ObligationSelectionState<TPlanId>,
  options: { requestId: string; currentBalance?: bigint },
): BuildResolveArgsResult<TPlanId> {
  if (!isValidRequestId(options.requestId)) {
    return { ok: false, reason: "invalid_request_id" };
  }
  if (state.requiresReconfirm) {
    return { ok: false, reason: "reconfirm_required" };
  }
  if (state.conflicts.length > 0) {
    return { ok: false, reason: "unresolved_conflicts" };
  }
  if (state.selectedKeys.length === 0) {
    return { ok: false, reason: "empty_selection" };
  }
  if (
    state.selectedKeys.length > state.maxBatchSize ||
    state.selectedKeys.length > MAX_OBLIGATION_BATCH_SIZE
  ) {
    return { ok: false, reason: "batch_limit_exceeded" };
  }
  if ((options.currentBalance ?? state.balance ?? null) === null) {
    return { ok: false, reason: "missing_balance" };
  }

  const ordered = sortObligationsOldestFirst(
    state.selectedKeys.map((key) => state.currentSnapshots[key]!),
  );

  return {
    ok: true,
    args: {
      protect: {
        requestId: options.requestId,
        accountVersion: state.accountVersion,
      },
      items: ordered.map(({ planId, slot, revision }) => ({ planId, slot, revision })),
      action: state.action,
    },
  };
}

const CONFLICT_ERROR_PATTERN =
  /\b(account changed|bill changed|obligation changed|balance changed|transaction changed|already resolved|stale version|conflict)\b/i;

/** Returns true when an error indicates a stale version or concurrent modification requiring refresh. */
export function isObligationConflictError(error: unknown): boolean {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : typeof error === "object" &&
            error !== null &&
            "message" in error &&
            typeof (error as { message: unknown }).message === "string"
          ? (error as { message: string }).message
          : "";
  return CONFLICT_ERROR_PATTERN.test(message);
}

/** Returns active (non-removed) manual balance checkpoints recorded after `activityAccountVersion`. */
export function findLaterCheckpoints(
  activityAccountVersion: number,
  checkpoints: readonly ReconciliationCheckpoint[],
): ReconciliationCheckpoint[] {
  assertNonNegativeInt(activityAccountVersion, "Activity accountVersion");
  return checkpoints
    .filter((checkpoint) => {
      assertNonNegativeInt(checkpoint.accountVersion, "Checkpoint accountVersion");
      return !checkpoint.removed && checkpoint.accountVersion > activityAccountVersion;
    })
    .sort((a, b) => a.accountVersion - b.accountVersion);
}

/**
 * Previews undoing a resolved obligation activity entry.
 *
 * - Reverses only the balance impact actually applied (`-activity.impact`).
 * - A zero-impact action (`impact === 0n`, e.g. reflected or skip) never creates a credit and never
 *   requires a checkpoint balance choice.
 * - Across an active later reconciliation checkpoint, a non-zero action explicitly exposes both
 *   `keep` ("Keep current balance") and `reverse` ("Reverse applied change") outcomes and blocks
 *   commit until the user picks one.
 */
export function previewObligationUndo<TActivityId extends string = string>(input: {
  activity: UndoableObligationActivity<TActivityId>;
  currentBalance: bigint;
  checkpoints?: readonly ReconciliationCheckpoint[];
  selectedChoice?: UndoBalanceChoice;
}): ObligationUndoPreview<TActivityId> {
  const { activity, currentBalance } = input;
  if (activity.activityId.trim().length === 0) {
    throw new Error("Activity id must not be empty");
  }
  assertNonNegativeInt(activity.accountVersion, "Activity accountVersion");
  const restoredDueDate = optionalLocalDate(activity.dueDate, "Activity dueDate");
  const restoredOriginalDate = optionalLocalDate(activity.originalDate, "Activity originalDate");

  const laterCheckpoints = findLaterCheckpoints(activity.accountVersion, input.checkpoints ?? []);
  const latestCheckpoint = laterCheckpoints.at(-1) ?? null;
  const hasLaterCheckpoint = laterCheckpoints.length > 0;
  const appliedImpact = activity.impact;
  const isZeroImpact = appliedImpact === 0n;
  const alreadyReversed = activity.alreadyReversed === true;
  const requiresCheckpointChoice = !isZeroImpact && hasLaterCheckpoint;

  const restoredOccurrence: OccurrenceRef | null =
    activity.seriesId !== undefined && activity.slot !== undefined
      ? toOccurrenceRef({ seriesId: activity.seriesId, slot: activity.slot })
      : null;

  const restoredDate = restoredDueDate ?? restoredOriginalDate;

  if (isZeroImpact) {
    return {
      activityId: activity.activityId,
      name: activity.name,
      appliedImpact,
      isZeroImpact: true,
      hasLaterCheckpoint,
      laterCheckpoints,
      latestCheckpoint,
      requiresCheckpointChoice: false,
      selectedChoice: null,
      choices: null,
      currentBalance,
      balanceChange: 0n,
      resultingBalance: currentBalance,
      restoredDate,
      restoredOriginalDate,
      restoredOccurrence,
      alreadyReversed,
      canCommit: !alreadyReversed,
    };
  }

  const reverseDelta = -appliedImpact;

  if (requiresCheckpointChoice) {
    const keep: UndoChoicePreview = {
      choice: "keep",
      balanceChange: 0n,
      resultingBalance: currentBalance,
      restoresOutstanding: true,
    };
    const reverse: UndoChoicePreview = {
      choice: "reverse",
      balanceChange: reverseDelta,
      resultingBalance: currentBalance + reverseDelta,
      restoresOutstanding: true,
    };
    const selectedChoice = input.selectedChoice ?? null;
    const chosen = selectedChoice === "keep" ? keep : selectedChoice === "reverse" ? reverse : null;

    return {
      activityId: activity.activityId,
      name: activity.name,
      appliedImpact,
      isZeroImpact: false,
      hasLaterCheckpoint: true,
      laterCheckpoints,
      latestCheckpoint,
      requiresCheckpointChoice: true,
      selectedChoice,
      choices: { keep, reverse },
      currentBalance,
      balanceChange: chosen ? chosen.balanceChange : null,
      resultingBalance: chosen ? chosen.resultingBalance : null,
      restoredDate,
      restoredOriginalDate,
      restoredOccurrence,
      alreadyReversed,
      canCommit: !alreadyReversed && chosen !== null,
    };
  }

  return {
    activityId: activity.activityId,
    name: activity.name,
    appliedImpact,
    isZeroImpact: false,
    hasLaterCheckpoint: false,
    laterCheckpoints: [],
    latestCheckpoint: null,
    requiresCheckpointChoice: false,
    selectedChoice: null,
    choices: null,
    currentBalance,
    balanceChange: reverseDelta,
    resultingBalance: currentBalance + reverseDelta,
    restoredDate,
    restoredOriginalDate,
    restoredOccurrence,
    alreadyReversed,
    canCommit: !alreadyReversed,
  };
}

/**
 * Builds the exact `api.bills.undoObligation` payload.
 * Refuses to omit `choice` when a non-zero undo crosses a later checkpoint, never attaches a
 * balance choice to a zero-impact undo, and refuses `"keep"` when no later checkpoint exists.
 */
export function buildUndoObligationArgs<TActivityId extends string = string>(input: {
  activity: UndoableObligationActivity<TActivityId>;
  currentBalance: bigint;
  accountVersion: number;
  requestId: string;
  checkpoints?: readonly ReconciliationCheckpoint[];
  choice?: UndoBalanceChoice;
}): BuildUndoArgsResult<TActivityId> {
  if (!isValidRequestId(input.requestId)) {
    return { ok: false, reason: "invalid_request_id" };
  }
  if (!Number.isSafeInteger(input.accountVersion) || input.accountVersion < 0) {
    return { ok: false, reason: "invalid_account_version" };
  }

  const preview = previewObligationUndo({
    activity: input.activity,
    currentBalance: input.currentBalance,
    checkpoints: input.checkpoints,
    selectedChoice: input.choice,
  });

  if (preview.alreadyReversed) {
    return { ok: false, reason: "already_reversed" };
  }

  if (preview.isZeroImpact) {
    return {
      ok: true,
      args: {
        protect: {
          requestId: input.requestId,
          accountVersion: input.accountVersion,
        },
        activityId: input.activity.activityId,
      },
    };
  }

  if (preview.requiresCheckpointChoice) {
    if (!input.choice) {
      return { ok: false, reason: "checkpoint_choice_required" };
    }
    return {
      ok: true,
      args: {
        protect: {
          requestId: input.requestId,
          accountVersion: input.accountVersion,
        },
        activityId: input.activity.activityId,
        choice: input.choice,
      },
    };
  }

  if (input.choice === "keep") {
    return { ok: false, reason: "checkpoint_choice_not_applicable" };
  }

  return {
    ok: true,
    args: {
      protect: {
        requestId: input.requestId,
        accountVersion: input.accountVersion,
      },
      activityId: input.activity.activityId,
      ...(input.choice !== undefined && { choice: input.choice }),
    },
  };
}

/**
 * Produces a derived `ForecastInput` reflecting a pending resolution preview: adjusts recorded
 * balance by the resolution's impact and marks the resolved occurrences settled so their forecast
 * reservations are removed without double deduction.
 */
export function applyObligationResolutionToForecastInput(
  input: ForecastInput,
  resolution: {
    items: readonly Pick<BillObligation, "seriesId" | "slot" | "amount">[];
    action: ObligationAction;
  },
): ForecastInput {
  const balanceDelta = resolutionBalanceImpact(resolution.items, resolution.action);
  const settledByKey = new Map<ObligationKey, OccurrenceRef>();
  for (const ref of input.settled ?? []) {
    settledByKey.set(obligationKey(ref), ref);
  }
  for (const item of resolution.items) {
    const ref = toOccurrenceRef(item);
    settledByKey.set(obligationKey(ref), ref);
  }

  return {
    ...input,
    balance: input.balance + balanceDelta,
    settled: [...settledByKey.values()],
  };
}

/**
 * Produces a derived `ForecastInput` reflecting an undo preview: applies only the previewed
 * balance change (`0n` for zero-impact or `"keep"`, `-impact` for `"reverse"`) and removes the
 * restored occurrence from `settled` so it re-enters the forecast as outstanding.
 */
export function applyObligationUndoToForecastInput(
  input: ForecastInput,
  undo: {
    preview: Pick<ObligationUndoPreview, "balanceChange" | "restoredOccurrence">;
  },
): ForecastInput {
  if (undo.preview.balanceChange === null) {
    throw new Error("Cannot preview forecast undo before selecting a checkpoint choice");
  }
  const restoreKey = undo.preview.restoredOccurrence
    ? obligationKey(undo.preview.restoredOccurrence)
    : null;
  const settled = (input.settled ?? []).filter(
    (ref) => restoreKey === null || obligationKey(ref) !== restoreKey,
  );

  return {
    ...input,
    balance: input.balance + undo.preview.balanceChange,
    settled,
  };
}
