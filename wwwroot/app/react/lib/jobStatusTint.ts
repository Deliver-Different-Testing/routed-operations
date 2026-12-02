import classes from './jobStatusTint.module.css';

// CSS-module class for the Accepted job status (tucJobStatus 2, legacy
// udispatch.less .status.A). Shared by the Run Viewer status pill and the
// Scan Manager "Awaiting <Leg> pickup" chips (#897), so the two stay equal.
export const ACCEPTED_STATUS_TINT = classes.accepted;
