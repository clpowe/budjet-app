type BoundedQuery<T> = {
  take: (n: number) => Promise<T[]>;
  paginate: (opts: { numItems: number; cursor: string | null }) => Promise<{
    page: T[];
    isDone: boolean;
    continueCursor: string;
  }>;
};

type BoundedPageResult<T> =
  | {
      kind: "items";
      items: T[];
      isDone: boolean;
      continueCursor: string | null;
      paginated: boolean;
    }
  | { kind: "exceeded" };

/**
 * Reads up to `limit` items from an indexed query while respecting Convex's single-`.paginate()`
 * limit per function execution:
 * - When `cursor === null` and the table has `<= limit` rows, `.take(limit + 1)` reads the whole
 *   table in one bounded call without spending the `.paginate()` slot.
 * - When the table exceeds `limit` (or `cursor !== null`), uses at most one `.paginate()` call
 *   when `allowPaginate` is true and `!usedPaginate`.
 */
async function readBoundedPage<T>(
  makeQuery: () => BoundedQuery<T>,
  cursor: string | null,
  limit: number,
  allowPaginate: boolean,
  usedPaginate: boolean,
): Promise<BoundedPageResult<T>> {
  if (cursor !== null) {
    if (!allowPaginate || usedPaginate) return { kind: "exceeded" };
    const page = await makeQuery().paginate({ numItems: limit, cursor });
    return {
      kind: "items",
      items: page.page,
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
      paginated: true,
    };
  }

  const probe = await makeQuery().take(limit + 1);
  if (probe.length <= limit) {
    return {
      kind: "items",
      items: probe,
      isDone: true,
      continueCursor: null,
      paginated: false,
    };
  }

  if (!allowPaginate || usedPaginate) return { kind: "exceeded" };
  const page = await makeQuery().paginate({ numItems: limit, cursor: null });
  return {
    kind: "items",
    items: page.page,
    isDone: page.isDone,
    continueCursor: page.isDone ? null : page.continueCursor,
    paginated: true,
  };
}

type PagedStep = (
  cursor: string | null,
  limit: number,
  allowPaginate: boolean,
  usedPaginate: boolean,
) => Promise<BoundedPageResult<unknown>>;

/** One resumable step: the rows it pages through and what to do with each. */
export function pagedStep<T>(
  makeQuery: () => BoundedQuery<T>,
  visit: (row: T) => void | Promise<void>,
): PagedStep {
  return async (cursor, limit, allowPaginate, usedPaginate) => {
    const res = await readBoundedPage(makeQuery, cursor, limit, allowPaginate, usedPaginate);
    if (res.kind === "items") for (const row of res.items) await visit(row);
    return res;
  };
}

/**
 * Advances `work` through `steps`, in key order, until `batchSize` rows are read,
 * the one `.paginate()` call is spent, or the last step finishes.
 */
export async function runSteps<Step extends string>(
  work: { step: Step; cursor: string | null },
  steps: Record<Step, PagedStep>,
  batchSize: number,
  allowPaginate: boolean,
): Promise<{ completed: boolean; exceeded: boolean; processed: number }> {
  const order = Object.keys(steps) as Step[];
  let remaining = batchSize;
  let processed = 0;
  let usedPaginate = false;

  while (remaining > 0) {
    const res = await steps[work.step](work.cursor, remaining, allowPaginate, usedPaginate);
    if (res.kind === "exceeded") return { completed: false, exceeded: true, processed };
    processed += res.items.length;
    remaining -= res.items.length;
    if (res.paginated) usedPaginate = true;
    if (!res.isDone) {
      work.cursor = res.continueCursor;
      break;
    }
    work.cursor = null;
    const next = order[order.indexOf(work.step) + 1];
    if (!next) return { completed: true, exceeded: false, processed };
    work.step = next;
    if (usedPaginate) break;
  }
  return { completed: false, exceeded: false, processed };
}
