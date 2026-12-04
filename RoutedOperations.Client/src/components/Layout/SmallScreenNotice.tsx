import { Alert } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { Monitor } from 'lucide-react';
import { Icon } from '../common/icon/Icon';

/** Below this width the planning screens (map, grids, builders) are cramped. */
export const MIN_COMFORTABLE_WIDTH = 1024;

/** Tells people on a narrow window that the planning screens work best on a larger one. */
export function SmallScreenNotice() {
  const narrow = useMediaQuery(`(max-width: ${MIN_COMFORTABLE_WIDTH - 1}px)`);
  if (!narrow) return null;
  return (
    <Alert role="status" variant="light" py={6} radius={0} icon={<Icon lucide={Monitor} size={16} />}>
      Planning screens work best on a larger window. Widen this one or use a desktop.
    </Alert>
  );
}
