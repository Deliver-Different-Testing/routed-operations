import { Box, Table } from '@mantine/core';
import classes from './RowErrorTable.module.css';
export interface RowError {
  rowNumber: number;
  jobNumber: string | null;
  error: string | null;
}

/** Row, job number and reason. A reason can hold several lines: the proc joins its errors with CRLF. */
export function RowErrorTable({ rows, testId }: { rows: RowError[]; testId?: string }) {
  return (
    <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" mah={288} className={classes.box1} data-testid={testId}>
      <Table className={classes.table1}>
        <Table.Thead className={classes.thead1}>
          <Table.Tr>
            <Table.Th className={classes.th1}>Row</Table.Th>
            <Table.Th className={classes.th1}>Job Number</Table.Th>
            <Table.Th className={classes.th1}>Error</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((row, i) => (
            <Table.Tr key={i} className={classes.tr1}>
              <Table.Td className={classes.td1}>{row.rowNumber}</Table.Td>
              <Table.Td className={classes.td1}>{row.jobNumber ?? '-'}</Table.Td>
              <Table.Td className={classes.td2} style={{ whiteSpace: 'pre-line' }}>{row.error}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Box>
  );
}
