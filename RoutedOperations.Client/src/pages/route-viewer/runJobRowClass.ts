import { cx } from '../../lib/cx';
import classes from './RunViewer.module.css';

// Class list for a job row in the Route Viewer run table.
// c10 = row border + pointer, c7 = route master (gray + italic),
// c8 = selected highlight (active or multi-selected), c9 = hover background.
export function runJobRowClass(isRouteMaster: boolean | undefined, active: boolean, multiSel: boolean): string {
  return cx(classes.c10, isRouteMaster && classes.c7, active || multiSel ? classes.c8 : classes.c9);
}
