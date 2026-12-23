/** Running balance over events that are already in forecast order. Integer cents throughout. */
export function runTimeline<T extends { amount: bigint }>(opening: bigint, events: readonly T[]) {
  let running = opening;
  let lowest = opening;
  const rows = events.map((event) => {
    running += event.amount;
    if (running < lowest) lowest = running;
    return { ...event, running };
  });
  return { rows, lowest, closing: running };
}
