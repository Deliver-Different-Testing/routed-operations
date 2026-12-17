// Cheetah R3 (2026-11-28): when one run is selected, the map shows that
// run's driver at their last GPS fix even if the "All couriers" envelope
// set does not include them. Pure so it can be unit-tested.

export interface CourierPosition {
  courierId: number;
  courierCode: string | null;
  vehicleType: string | null;
  latitude: number | string | null;
  longitude: number | string | null;
  timestamp: string | null;
}

export interface DriverMarker {
  courierId: number;
  lat: number;
  lng: number;
  label: string;
}

// F4: [Timestamp] arrives as the tenant's wall clock with no offset (the
// API shifts the SQL host's NZ clock into the tenant zone, UC #1169), so
// read the HH:mm as written. new Date() would shift it by the browser's
// offset.
export function fixTimeLabel(timestamp: string | null | undefined): string | null {
  const m = timestamp ? /[T ](\d{2}):(\d{2})/.exec(timestamp) : null;
  return m ? `${m[1]}:${m[2]}` : null;
}

// F5: one failed request must not stop the poll for good. After an error
// try again every 2 minutes; a success puts it back to every 30 s.
export const MAP_POLL_MS = 30_000;
export const MAP_POLL_AFTER_ERROR_MS = 120_000;
export function mapPollInterval(enabled: boolean, status: string): number | false {
  if (!enabled) return false;
  return status === 'error' ? MAP_POLL_AFTER_ERROR_MS : MAP_POLL_MS;
}

const coord = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v));
  return Number.isFinite(n) && n !== 0 ? n : null;
};

/**
 * Marker for the selected run's driver, or null when there is no usable
 * fix. Drawn even when the "All couriers" layer is on: that layer skips
 * this courier (flagLayerCouriers), because its flags sit under the job
 * pins and the driver would be hidden again (urgent prod 1 Dec 2026).
 */
export function runDriverMarker(
  last: CourierPosition | null | undefined,
): DriverMarker | null {
  if (!last) return null;
  const lat = coord(last.latitude);
  const lng = coord(last.longitude);
  if (lat == null || lng == null) return null;
  const name = [last.courierCode, last.vehicleType].filter(Boolean).join(' ') || `Courier ${last.courierId}`;
  const time = fixTimeLabel(last.timestamp);
  return { courierId: last.courierId, lat, lng, label: time ? `${name} ${time}` : name };
}

/**
 * Couriers for the "All couriers" flag layer, minus the run driver when
 * the run driver car is drawn, so one courier is never both a flag
 * under the pins and a car above them.
 */
export function flagLayerCouriers<T extends { courierId: number }>(
  envelope: T[] | null | undefined,
  drawnDriverCourierId: number | null | undefined,
): T[] {
  if (!envelope) return [];
  return drawnDriverCourierId == null
    ? envelope
    : envelope.filter((c) => c.courierId !== drawnDriverCourierId);
}
