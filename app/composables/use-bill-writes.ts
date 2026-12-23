/**
 * Protection for financial writes on a reviewed household. Legacy households
 * pass no version and send nothing extra. Retrying identical arguments reuses
 * the request ID, so a write that did land is not applied twice.
 */
export function useBillWrites() {
  const ids = new Map<string, string>();
  return function protect(accountVersion: number | undefined, operation: string, args: unknown) {
    if (accountVersion === undefined) return {};
    const key = JSON.stringify([operation, accountVersion, args], (_key, value: unknown) =>
      typeof value === "bigint" ? `${value}n` : value,
    );
    let requestId = ids.get(key);
    if (!requestId) ids.set(key, (requestId = crypto.randomUUID()));
    return { protect: { requestId, accountVersion } };
  };
}
