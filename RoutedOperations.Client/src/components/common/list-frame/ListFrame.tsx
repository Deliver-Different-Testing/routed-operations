import type { ReactNode } from 'react';
import { Group, Stack, Text, TextInput } from '@mantine/core';
import { Search, SearchX } from 'lucide-react';
import { Icon } from '../icon/Icon';
import { LoadingState } from '../LoadingState';
import { NoData } from '../no-data';
import { Button } from '../Button';
import classes from './ListFrame.module.css';

// One frame for the Schedules lists (Schedules, Schedule Bundles, Zone groups,
// Recurring routes): search box, filter bar, row count, loading, error, empty
// state with "clear filters", and a footer slot for paging. The table itself
// (columns, row actions, expanders) stays with each list: share the frame,
// not the cells.

export interface ListFrameSearch {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  /** Accessible name of the search box. */
  label: string;
}

export interface ListFrameProps {
  /** Accessible name of the list region. */
  label: string;
  search?: ListFrameSearch;
  /** Filter controls, laid out in one wrapping row. */
  filters?: ReactNode;
  /** Row count text, announced politely. */
  status?: ReactNode;
  /** Applied filter chips under the bar. */
  chips?: ReactNode;
  loading?: boolean;
  loadingText?: string;
  /** Custom loading node (a skeleton) instead of the default LoadingState. */
  skeleton?: ReactNode;
  /** Any truthy value shows the error state. The raw message is never shown. */
  error?: unknown;
  /** Plain message for the error state, e.g. "Couldn't load the schedules." */
  errorText?: string;
  onRetry?: () => void;
  /** No rows to show (after filters). */
  empty?: boolean;
  /** Filters or search are hiding rows: the empty state offers to clear them. */
  filtered?: boolean;
  emptyTitle?: string;
  emptyMessage?: string;
  filteredEmptyTitle?: string;
  filteredEmptyMessage?: string;
  onClearFilters?: () => void;
  clearFiltersText?: string;
  /** Action for the unfiltered empty state, e.g. "Add route". */
  emptyActionText?: string;
  onEmptyAction?: () => void;
  /** Paging, shown only with rows. */
  footer?: ReactNode;
  /** Extra content under the frame that is always rendered (modals). */
  after?: ReactNode;
  children?: ReactNode;
  testId?: string;
}

export function ListFrame({
  label,
  search,
  filters,
  status,
  chips,
  loading = false,
  loadingText = 'Loading...',
  skeleton,
  error,
  errorText = "Couldn't load this list.",
  onRetry,
  empty = false,
  filtered = false,
  emptyTitle = 'Nothing here yet',
  emptyMessage = '',
  filteredEmptyTitle = 'Nothing matches these filters',
  filteredEmptyMessage = 'Change or clear the filters to see more.',
  onClearFilters,
  clearFiltersText = 'Clear filters',
  emptyActionText,
  onEmptyAction,
  footer,
  after,
  children,
  testId,
}: ListFrameProps) {
  let body: ReactNode;
  if (loading) {
    body = skeleton ?? <LoadingState>{loadingText}</LoadingState>;
  } else if (error) {
    body = (
      <Stack role="alert" align="center" gap="xs" p="md" className={classes.error} data-testid="list-frame-error">
        <Text size="sm">{errorText} Check your connection and try again.</Text>
        {onRetry && <Button variant="neutral" size="sm" type="button" onClick={onRetry}>Try again</Button>}
      </Stack>
    );
  } else if (empty) {
    body = filtered ? (
      <NoData
        compact
        icon={<Icon lucide={SearchX} />}
        title={filteredEmptyTitle}
        message={filteredEmptyMessage}
        showAction={!!onClearFilters}
        actionText={clearFiltersText}
        onAction={onClearFilters}
      />
    ) : (
      <NoData
        compact
        title={emptyTitle}
        message={emptyMessage}
        showAction={!!onEmptyAction && !!emptyActionText}
        actionText={emptyActionText}
        onAction={onEmptyAction}
      />
    );
  } else {
    body = children;
  }

  return (
    <Stack gap="sm" className={classes.frame} role="region" aria-label={label} data-testid={testId}>
      {search && (
        <TextInput
          type="search"
          w="100%"
          aria-label={search.label}
          placeholder={search.placeholder}
          leftSection={<Icon lucide={Search} size={14} />}
          value={search.value}
          onChange={(e) => search.onChange(e.currentTarget.value)}
        />
      )}
      {(filters || status != null) && (
        <Group gap="md" wrap="wrap" className={classes.bar}>
          {filters}
          <Text component="span" fz="xs" className={classes.status} role="status" aria-live="polite">
            {status}
          </Text>
        </Group>
      )}
      {chips}
      {body}
      {!loading && !error && !empty && footer}
      {after}
    </Stack>
  );
}

/** Small label in front of a filter control, same look on every list. */
export function FilterLabel({ children }: { children: ReactNode }) {
  return <Text component="span" fz="xs" className={classes.filterLabel}>{children}</Text>;
}

export const listFrameClasses = classes;
