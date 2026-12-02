import { CloseButton } from '@mantine/core';

// Shared close-icon button for inline modals in pages/recurring-routes/*, so
// every modal has the same close affordance.
export function ModalCloseButton({ onClose, className }: { onClose: () => void; className?: string }) {
  return <CloseButton onClick={onClose} aria-label="Close" className={className} />;
}
