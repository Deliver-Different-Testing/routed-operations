/**
 * UC #1208. A schedule's pickup zone group (PickupPostcodeGroupId) does two
 * different jobs depending on BookPickup:
 *   - BookPickup on: it is the collection area for the booked collection.
 *   - BookPickup off: no collection is booked, but it still limits which
 *     sender postcodes are offered the schedule (booking SQL, same as legacy
 *     ClientManager's "Collection Zone"). Steve D5: keep that, show it.
 * These labels keep the zone group panel and the Route tab saying the same.
 */

/** "Used for" badge on the zone group panel for a pickup-side reference. */
export function pickupUseLabel(pickupBooksCollection: boolean | undefined): string {
  return pickupBooksCollection === false ? 'Sender area (no collection)' : 'Pickup';
}

/** Headline of a depot-origin Depot card on the Route tab. */
export function depotOriginHeadline(
  depotName: string,
  chainHasCollection: boolean,
  senderAreaGroupName: string | null,
): string {
  if (chainHasCollection) {
    return `From ${depotName}`;
  }
  if (senderAreaGroupName) {
    return `From ${depotName}, offered to senders in ${senderAreaGroupName} (no collection booked)`;
  }
  return `From ${depotName} (lane origin, no collection booked)`;
}

/**
 * Footer under "Schedules using this group". The pickup count includes
 * schedules that only use the group as a sender area, so say how many of
 * them book no collection; the badges above then match the total.
 */
export function scheduleTotalsText(
  deliveryCount: number,
  pickupCount: number,
  senderAreaOnlyCount: number,
): string {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const base = `${plural(deliveryCount, 'delivery schedule')}, ${plural(pickupCount, 'pickup schedule')}`;
  return senderAreaOnlyCount > 0
    ? `${base} (${senderAreaOnlyCount} of them sender area only, no collection)`
    : base;
}
