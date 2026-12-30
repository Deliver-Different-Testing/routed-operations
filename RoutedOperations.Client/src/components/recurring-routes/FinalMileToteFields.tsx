import { useEffect, useState } from 'react';
import { Box, Group, Switch, Text, TextInput, UnstyledButton } from '@mantine/core';
import { Button } from '../common/Button';
import { LoadingState } from '../common/LoadingState';
import {
  FinalMileDeliveryMode,
  recurringRouteService,
  type FinalMileDeliveryModeValue,
  type RouteLinkableBooking,
} from '../../services/recurringRouteService';
import classes from './FinalMileToteFields.module.css';

export interface FinalMileToteFieldsProps {
  /** Route the booking search ranks against; 0 for a route not saved yet. */
  routeId: number;
  toteScanning: boolean;
  masterBookingId: number | null;
  masterLabel: string | null;
  deliveryMode: FinalMileDeliveryModeValue;
  onToteScanningChange: (on: boolean) => void;
  onMasterChange: (bookingId: number | null, label: string | null) => void;
  onDeliveryModeChange: (mode: FinalMileDeliveryModeValue) => void;
  /** Shows the state with every control disabled and no search box. */
  readOnly?: boolean;
  /** Why the controls are disabled, shown under the switch when readOnly. */
  readOnlyReason?: string;
}

/**
 * Final-mile tote scanning fields (spec 4.1 and 4.7): the switch, the master
 * job picker and the delivery mode. Shared by the route editor and the
 * schedule drawer so both edit the master the same way. Only a final-mile
 * route has a master: a first-mile route's driver never scans a tote onto a
 * vehicle at the depot. The master is optional (final-mile route setup spec
 * 3.2): the switch decides whether the picker and the mode buttons apply.
 */
export function FinalMileToteFields({
  routeId,
  toteScanning,
  masterBookingId,
  masterLabel,
  deliveryMode,
  onToteScanningChange,
  onMasterChange,
  onDeliveryModeChange,
  readOnly = false,
  readOnlyReason,
}: FinalMileToteFieldsProps) {
  const [bookingQuery, setBookingQuery] = useState('');
  const [bookingResults, setBookingResults] = useState<RouteLinkableBooking[]>([]);
  const [searchingBookings, setSearchingBookings] = useState(false);

  // Booking search for the master picker. Two characters minimum and
  // debounced, the same shape the linehaul picker uses, because this searches
  // every active parent booking rather than a route-scoped list.
  useEffect(() => {
    const term = bookingQuery.trim();
    if (term.length < 2) {
      setBookingResults([]);
      return;
    }
    let cancelled = false;
    setSearchingBookings(true);
    const t = window.setTimeout(() => {
      recurringRouteService.getLinkableBookings(routeId, term)
        .then((r) => { if (!cancelled) setBookingResults(r.response ?? []); })
        .catch(() => { if (!cancelled) setBookingResults([]); })
        .finally(() => { if (!cancelled) setSearchingBookings(false); });
    }, 250);
    return () => { cancelled = true; window.clearTimeout(t); };
  }, [bookingQuery, routeId]);

  return (
    <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" p={8} className={classes.box}>
      <label className={classes.switchLabel}>
        <Switch size="xs" data-testid="final-mile-tote-switch"
          checked={toteScanning}
          disabled={readOnly}
          onChange={(e) => onToteScanningChange(e.target.checked)} />
        Use tote scanning on this route
      </label>
      {readOnly && readOnlyReason && (
        <Text component="p" className={classes.hint} data-testid="final-mile-tote-readonly">{readOnlyReason}</Text>
      )}
      {!toteScanning && (
        <Text component="p" className={classes.hint}>Drivers get each delivery as its own job.</Text>
      )}
      {toteScanning && (<>
      <div>
        <Text component="span" display="block" fw={500} mb={4} className={classes.hint}>
          Master job
        </Text>
        {masterBookingId ? (
          <Group gap={8} justify="space-between" wrap="nowrap" bd="1px solid var(--dd-outline-variant)" bdrs="sm" px={8} py={6} fz="xs" className={classes.masterRow}>
            <Text component="span" truncate fw={500} className={classes.textColour} title={masterLabel ?? undefined}>
              {masterLabel ?? `Booking #${masterBookingId}`}
            </Text>
            {!readOnly && (
              <Button className={classes.noShrink} variant="ghost" size="sm" type="button" data-testid="clear-final-mile-master"
                onClick={() => onMasterChange(null, null)}>Clear</Button>
            )}
          </Group>
        ) : readOnly ? (
          <Text component="p" className={classes.hint}>No master job set.</Text>
        ) : (
          <>
            <TextInput value={bookingQuery} onChange={(e) => setBookingQuery(e.target.value)}
              data-testid="final-mile-master-search"
              aria-label="Search for the master job"
              placeholder="Search by job number, name, client or address..." />
            {bookingQuery.trim().length >= 2 && (
              <Box mt={4} bd="1px solid var(--dd-outline-variant)" bdrs="sm" mah={160} className={classes.results}>
                {searchingBookings && (
                  <LoadingState>Searching...</LoadingState>
                )}
                {!searchingBookings && bookingResults.length === 0 && (
                  <Box px={8} py={6} className={classes.hint}>No matching bookings.</Box>
                )}
                {!searchingBookings && bookingResults.map((b) => (
                  <UnstyledButton key={b.bookingId} type="button"
                    disabled={b.isLinehaulMasterElsewhere}
                    title={b.isLinehaulMasterElsewhere
                      ? 'This booking is the master job of a linehaul run. Clear it there first.'
                      : undefined}
                    onClick={() => {
                      onMasterChange(b.bookingId, b.jobName || b.clientName
                        ? `${b.jobNumber} - ${b.jobName ?? b.clientName}`
                        : b.jobNumber);
                      setBookingQuery('');
                      setBookingResults([]);
                    }}
                    w="100%" ta="left" px={8} py={6} fz="xs" display="flex" className={classes.result}>
                    <Text component="span" truncate>
                      <Text component="span" fw={500} className={classes.textColour}>{b.jobNumber}</Text>
                      {(b.jobName || b.clientName) && (
                        <Text component="span" className={classes.dimmed}> - {b.jobName ?? b.clientName}</Text>
                      )}
                    </Text>
                    {b.isLinehaulMasterElsewhere && (
                      <Text component="span" c="orange" bg="var(--mantine-color-orange-light)" px={6} py={2} className={classes.badge}>
                        linehaul master
                      </Text>
                    )}
                    {!b.isLinehaulMasterElsewhere && b.linkedRouteId != null && !b.linkedToThisRoute && (
                      <Text component="span" className={classes.otherRoute}>on another route</Text>
                    )}
                  </UnstyledButton>
                ))}
              </Box>
            )}
          </>
        )}
        <Text component="p" mt={4} className={classes.hint}>
          The booking whose daily job the driver opens to scan totes on at the
          depot and off at the destination.
        </Text>
      </div>

      <div>
        <Text component="span" display="block" fw={500} mb={4} className={classes.hint}>
          Delivery scanning
        </Text>
        <Group gap={8} align="stretch" wrap="wrap">
          {([
            [FinalMileDeliveryMode.SealedTotes, 'Accept sealed totes', 'Scan the tote; everything inside is delivered.'],
            [FinalMileDeliveryMode.ScanEachItem, 'Scan each item out', 'Scan the tote, then every item out of it.'],
          ] as const).map(([value, label, hint]) => (
            <Button variant="neutral" size="sm" active={deliveryMode === value} key={value} type="button" title={hint}
              data-testid={`delivery-mode-${value}`}
              disabled={readOnly || masterBookingId == null}
              onClick={() => onDeliveryModeChange(value)}>
              {label}
            </Button>
          ))}
        </Group>
        <Text component="p" mt={4} className={classes.hint}>
          {masterBookingId == null
            ? 'Set a master job first: the mode is stored on it.'
            : 'What the destination expects. The lab decides, not the driver.'}
        </Text>
      </div>
      </>)}
    </Box>
  );
}
