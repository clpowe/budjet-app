/**
 * The readable part of an error, for showing to the user. Convex wraps errors thrown in
 * functions as "[CONVEX M(...)] [Request ID: …] Server Error\nUncaught Error: <message>\n at …";
 * this returns just `<message>`.
 */
export function userErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;

  const match = /Uncaught \w*Error: ([^\n]+)/.exec(error.message);
  return (match?.[1] ?? error.message).trim() || fallback;
}
