import type { ReactNode } from 'react';

export interface NoDataProps {
  title?: string;
  /** Message below the title. */
  message?: string;
  /** Prefer an `<Icon lucide={...}/>` or `<Icon tabler={...}/>` element; NoData sizes it. */
  icon?: ReactNode;
  showAction?: boolean;
  actionText?: string;
  onAction?: () => void;
}
