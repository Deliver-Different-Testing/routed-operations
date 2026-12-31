import { Text, Tooltip, UnstyledButton } from '@mantine/core';
import { Fragment, type ReactNode } from 'react';

/** Show up to `max` names then "+N", and the full list on hover and on
 *  keyboard focus (rule 5). `fullList` is what the tooltip lists, one per
 *  line; it defaults to `names`. `renderName` draws one shown name (a link
 *  or chip); plain text when omitted. `total` is the real count when only
 *  some names are known. With no names it shows `empty`. With `onClick` the
 *  list is one button (the names must then be plain text). `label` says
 *  what the list is, for screen readers. */
export function NameList({
  names,
  fullList,
  max = 3,
  empty = 'None',
  renderName,
  total,
  onClick,
  testId = 'name-list',
  label,
}: {
  names: string[];
  fullList?: string[];
  max?: number;
  empty?: string;
  renderName?: (name: string, index: number) => ReactNode;
  total?: number;
  onClick?: () => void;
  testId?: string;
  label?: string;
}) {
  if (names.length === 0) {
    return (
      <Text span fz="sm" c="dimmed" data-testid={testId}>
        {empty}
      </Text>
    );
  }
  const shown = names.slice(0, max);
  const count = Math.max(total ?? 0, names.length);
  const more = count - shown.length;
  const known = fullList ?? names;
  const unknown = count - known.length;
  const list = unknown > 0 ? [...known, `and ${unknown} more`] : known;
  return (
    <Tooltip
      label={list.map((n, i) => (
        <div key={i}>{n}</div>
      ))}
      multiline
      maw={360}
      withinPortal
      events={{ hover: true, focus: true, touch: true }}
      openDelay={150}
    >
      <UnstyledButton
        component={onClick ? 'button' : 'span'}
        type={onClick ? 'button' : undefined}
        onClick={onClick ? (e: React.MouseEvent) => { e.stopPropagation(); onClick(); } : undefined}
        data-testid={testId}
        role={onClick ? undefined : 'group'}
        tabIndex={0}
        aria-label={`${label ? `${label} (${count})` : `${count} ${count === 1 ? 'item' : 'items'}`}: ${list.join(', ')}`}
        style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 4, minWidth: 0, cursor: onClick ? 'pointer' : 'inherit', textAlign: 'left' }}
        c={onClick ? 'brand' : undefined}
      >
        {shown.map((n, i) => (
          <Fragment key={`${n}-${i}`}>
            {renderName ? renderName(n, i) : (
              <Text span fz="sm" c="inherit" style={{ overflowWrap: 'anywhere' }}>
                {n}
                {i < shown.length - 1 ? ',' : ''}
              </Text>
            )}
          </Fragment>
        ))}
        {more > 0 && (
          <Text span fz="sm" c="dimmed" data-testid={`${testId}-more`}>
            +{more}
          </Text>
        )}
      </UnstyledButton>
    </Tooltip>
  );
}
