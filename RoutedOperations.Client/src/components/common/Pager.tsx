import { Group, Pagination, Text } from '@mantine/core';

interface Props {
  /** 1-based current page. */
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
  /** Optional "1-25 of 80" summary shown on the left. */
  summary?: string;
}

/** Shared pager on Mantine Pagination (1-based). Renders nothing for a single page. */
export function Pager({ page, pageCount, onChange, summary }: Props) {
  if (pageCount <= 1) return null;
  return (
    <Group justify={summary ? 'space-between' : 'center'} wrap="nowrap" px={8} py={6}>
      {summary && <Text fz="xs" c="dimmed">{summary}</Text>}
      <Pagination
        total={pageCount}
        value={page}
        onChange={onChange}
        siblings={1}
        withEdges
        getItemProps={(p) => ({ 'aria-label': `Page ${p}` })}
        getControlProps={(control) => ({
          'aria-label': { first: 'First page', previous: 'Previous page', next: 'Next page', last: 'Last page' }[control],
        })}
      />
    </Group>
  );
}
