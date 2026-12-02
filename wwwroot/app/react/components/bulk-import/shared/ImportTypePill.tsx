import classes from './ImportTypePill.module.css';
interface Props {
  type: string | null | undefined;
  size?: 'sm' | 'md';
  isUsTenant?: boolean;
}

/**
 * ImportTypePill - the coloured chip rendered against every row in the
 * Bulk Import table. Cyan means the row was booked as on-demand (fires
 * WS_stpJob_Insert), grey means routed (goes onto a tblBulkJob run).
 * The server surfaces the raw string `type` as 'ondemand' or 'routed';
 * anything else falls through to a neutral badge. NZ tenants see the
 * routed rows labelled as "Scheduled".
 */
export function ImportTypePill({ type, size = 'md', isUsTenant = false }: Props) {
  const normalised = (type ?? '').toLowerCase();
  let label = 'Unknown';
  let colour = classes.unknown;
  if (normalised === 'ondemand' || normalised === 'on-demand') {
    label = 'On-Demand';
    colour = classes.onDemand;
  } else if (normalised === 'routed') {
    label = isUsTenant ? 'Routed' : 'Scheduled';
    colour = classes.routed;
  }
  const sizing = size === 'sm' ? classes.sm : classes.md;
  return (
    <span
      className={`${classes.pill} ${sizing} ${colour}`}
    >
      {label}
    </span>
  );
}
