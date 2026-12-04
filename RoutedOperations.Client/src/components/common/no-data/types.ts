import type { ReactNode } from 'react';

export interface NoDataProps {
  title?: string;
  /** Message below the title. */
  message?: string;
  /** Prefer an `<Icon lucide={...}/>` or `<Icon tabler={...}/>` element; NoData sizes it. */
  icon?: ReactNode;
  /** Tighter padding and no minimum height, for small panels and table rows. */
  compact?: boolean;
  showAction?: boolean;
  actionText?: string;
  onAction?: () => void;
}
