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
  let colour = 'bg-[color:var(--dd-outline-variant)] text-[color:var(--mantine-color-dimmed)]';
  if (normalised === 'ondemand' || normalised === 'on-demand') {
    label = 'On-Demand';
    colour = 'bg-[color:var(--mantine-primary-color-light)] text-[color:var(--mantine-color-text)] border border-[color:var(--mantine-primary-color-filled)]';
  } else if (normalised === 'routed') {
    label = isUsTenant ? 'Routed' : 'Scheduled';
    colour = 'bg-[color:var(--dd-surface)] text-[color:var(--mantine-color-text)] border border-[color:var(--dd-outline-variant)]';
  }
  const sizing = size === 'sm' ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-0.5 text-xs';
  return (
    <span
      className={`inline-block rounded-full font-medium tracking-wide ${sizing} ${colour}`}
    >
      {label}
    </span>
  );
}
