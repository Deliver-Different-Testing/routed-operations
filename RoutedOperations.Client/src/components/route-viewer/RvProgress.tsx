import type { BulkRun } from '../../services/routeViewerService';
import type { ViewMode } from '../../lib/runViewerViewMode';
import { type completion, jobStatus, runStatus } from '../../lib/routeProgress';
import { ACCEPTED_STATUS_TINT } from '../../lib/jobStatusTint';
import classes from './RvProgress.module.css';

interface Props {
  label: string;
  progress: ReturnType<typeof completion>;
  acrossRow?: boolean;
}

export function RvProgress({ label, progress, acrossRow }: Props) {
  if (progress.state === 'unknown') return <span title="Counts unavailable">-</span>;
  if (progress.state === 'empty') return <span>No jobs</span>;
  const { done, total, remaining, percent, state } = progress;
  // Keep a partial day visibly distinct from both zero and complete.
  const display = percent > 0 && percent < 1 ? '<1' : Math.floor(percent);
  const description = `${done} of ${total} done, ${remaining} to do`;
  return (
    <div className={classes.progress} title={description}>
      <div className={classes.numbers}>
        <span>{done}/{total}</span>
        <strong>{display}%</strong>
      </div>
      <div
        role="progressbar" aria-label={`${label} jobs done`} aria-valuetext={description}
        aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}
        className={`${classes.track} ${acrossRow ? classes.acrossRow : ''}`}
      >
        <div className={classes.fill} data-state={state} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

type StatusProps = { run: BulkRun; mode?: ViewMode } | { jobCode: string | null };

export function RvStatus(props: StatusProps) {
  const kind = 'run' in props ? 'run' : 'job';
  const code = 'run' in props ? props.run.status : props.jobCode;
  const { label, tone } = 'run' in props ? runStatus(props.run, props.mode) : jobStatus(props.jobCode);
  const accepted = kind === 'job' && code?.trim().toUpperCase() === 'A';
  return (
    <span
      title={code ?? undefined}
      data-testid={`${kind}-status`}
      data-tone={tone}
      className={`${classes.status} ${accepted ? ACCEPTED_STATUS_TINT : classes[tone]}`}
    >
      {label}
    </span>
  );
}
