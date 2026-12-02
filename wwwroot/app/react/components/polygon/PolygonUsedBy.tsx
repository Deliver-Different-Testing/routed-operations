import { POLYGON_APPS, type BulkPolygon, type PolygonAppCode } from '../../services/bulkPolygonService';
import { APP_META, appsOf, remainingBinding, PERIMETER_CONFIRM_TEXT } from '../../lib/polygonFilters';
import { UnstyledButton, Text, Group, Box } from '@mantine/core';
import classes from './PolygonUsedBy.module.css';

/** Small app badges on a list row (Sch, AD, Rt, Zr, CB), or "not used" in
 *  italics when the polygon has no app (spec 4.4.2). */
export function PolygonAppBadges({ apps }: { apps?: PolygonAppCode[] | null }) {
  const own = appsOf({ apps });
  if (own.length === 0) {
    return <Text component="span" fs="italic" className={classes.c1} data-testid="pb-app-badges">not used</Text>;
  }
  return (
    <Text component="span" display="inline-flex" className={classes.c2} data-testid="pb-app-badges">
      {POLYGON_APPS.filter((a) => own.includes(a)).map((a) => (
        <Text key={a} title={APP_META[a].label}
          component="span" display="inline-block" px={4} bdrs="sm" fw={700} c="white" className={classes.c3}
          style={{ background: APP_META[a].colour }}>
          {APP_META[a].badge}
        </Text>
      ))}
    </Text>
  );
}

/** Ask before PERIMETER is turned on or off (spec 4.4.3), or before a City
 *  boundary polygon gets a new shape (review C4, pass
 *  PERIMETER_RESHAPE_TITLE). Resolves true on Continue. `confirm` is the
 *  page's useConfirm() function. */
export function confirmPerimeterChange(
  confirm: (opts: { title?: string; message: string; confirmLabel?: string; cancelLabel?: string }) => Promise<boolean>,
  title = 'City boundary',
): Promise<boolean> {
  return confirm({
    title,
    message: PERIMETER_CONFIRM_TEXT,
    confirmLabel: 'Continue',
    cancelLabel: 'Cancel',
  });
}

interface UsedByTogglesProps {
  apps: PolygonAppCode[];
  /** Called with the app and its new state. The caller confirms PERIMETER
   *  and saves. */
  onToggle: (app: PolygonAppCode, on: boolean) => void;
  disabled?: boolean;
  /** The saved polygon, for the Q4 "binding still applies" note. Omit on
   *  the create modal (a new drawing has no bindings). */
  polygon?: Partial<Pick<BulkPolygon, 'zoneMemberships' | 'postcodeGroupId' | 'zoneNameId' | 'attachedRouteCount' | 'attachedRoutes' | 'name'>>;
  /** Accessible-name suffix so each row's buttons are distinct. */
  nameSuffix?: string;
  /** 'chip' draws the polygon card's chips with a tick box (review C6, as
   *  in Steve's mock); the default is the round pill buttons. */
  variant?: 'pill' | 'chip';
}

/** "Used by" row of toggle buttons: Schedules, Auto Dispatch, Routes, Zone
 *  rating, City boundary (spec 4.4.3). */
export function PolygonUsedByToggles({ apps, onToggle, disabled = false, polygon, nameSuffix, variant = 'pill' }: UsedByTogglesProps) {
  // Q4: unticking an app the polygon is still bound to is allowed, but
  // availability keeps reading the binding. Say so in one line.
  const notes = polygon
    ? POLYGON_APPS
        .filter((a) => !apps.includes(a))
        .map((a) => ({ a, binding: remainingBinding(polygon, a) }))
        .filter((x): x is { a: PolygonAppCode; binding: string } => x.binding != null)
    : [];
  return (
    <div data-testid="pb-used-by">
      <Group gap={4}>
        <Text component="span" tt="uppercase" mr={2} className={classes.c4}>Used by</Text>
        {POLYGON_APPS.map((a) => {
          const on = apps.includes(a);
          if (variant === 'chip') {
            return (
              <UnstyledButton key={a} type="button" disabled={disabled}
                aria-pressed={on}
                aria-label={nameSuffix ? `${APP_META[a].label} for ${nameSuffix}` : APP_META[a].label}
                onClick={() => onToggle(a, !on)}
                title={APP_META[a].hint}
                data-testid="pb-used-by-chip"
                className={`${classes.c8} ${on
                  ? classes.c5
                  : classes.c6} ${a === 'PERIMETER' && on ? classes.c7 : ''}`}
                style={on ? { borderColor: APP_META[a].colour, background: `${APP_META[a].colour}22` } : undefined}>
                <Text aria-hidden="true"
                  component="span" display="inline-flex" w={12} h={12} bdrs="xs" bd="1px solid var(--dd-outline-variant)" lh={1} className={classes.c9}>
                  {on ? '✓' : ''}
                </Text>
                {APP_META[a].label}
              </UnstyledButton>
            );
          }
          return (
            <UnstyledButton key={a} type="button" disabled={disabled}
              aria-pressed={on}
              aria-label={nameSuffix ? `${APP_META[a].label} for ${nameSuffix}` : APP_META[a].label}
              onClick={() => onToggle(a, !on)}
              title={APP_META[a].hint}
              className={`${classes.c11} ${on
                ? classes.c10
                : classes.c6} ${a === 'PERIMETER' && on ? classes.c7 : ''}`}
              style={on ? { background: APP_META[a].colour, borderColor: APP_META[a].colour } : undefined}>
              {APP_META[a].label}
            </UnstyledButton>
          );
        })}
      </Group>
      {notes.map(({ a, binding }) => (
        <Box key={a} mt={2} c="orange" fs="italic" className={classes.c12} data-testid="pb-used-by-note">
          {APP_META[a].label} is off but this polygon still has {binding}; availability still uses the binding.
        </Box>
      ))}
    </div>
  );
}
