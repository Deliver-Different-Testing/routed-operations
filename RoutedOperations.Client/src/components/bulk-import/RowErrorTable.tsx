import { Box } from '@mantine/core';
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
      <table className={classes.table1}>
        <thead className={classes.thead1}>
          <tr>
            <th className={classes.th1}>Row</th>
            <th className={classes.th1}>Job Number</th>
            <th className={classes.th1}>Error</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className={classes.tr1}>
              <td className={classes.td1}>{row.rowNumber}</td>
              <td className={classes.td1}>{row.jobNumber ?? '-'}</td>
              <td className={classes.td2} style={{ whiteSpace: 'pre-line' }}>{row.error}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Box>
  );
}
