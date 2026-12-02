import { PanelResizeHandle } from 'react-resizable-panels';
import classes from './RvResizeHandle.module.css';

/** The gutter between cockpit boxes: a 2px sliver that glows on hover and drag, as on despatchweb's dispatch page. */
export function RvResizeHandle({ direction }: { direction: 'horizontal' | 'vertical' }) {
  // "horizontal" separates columns (a vertical sliver); "vertical" separates rows.
  return <PanelResizeHandle className={`${classes.handle} ${direction === 'horizontal' ? classes.col : classes.row}`} />;
}
