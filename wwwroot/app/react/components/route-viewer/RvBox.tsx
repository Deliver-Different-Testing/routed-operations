import type { ReactNode } from 'react';

// Standard chrome wrapper for a cockpit box, in despatchweb's dispatch-card
// look: a rounded card on the container surface, a fixed 48px header with a
// bold title and the actions on the right, and a keyline (not a colour change)
// between header and body. Sizing is owned by the surrounding
// react-resizable-panels Panel; RvBox stays presentational.
interface Props {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function RvBox({ title, actions, children, className }: Props) {
  return (
    <div
      style={{
        background: 'var(--dd-surface-container)',
        border: '1px solid var(--mantine-color-default-border)',
        borderRadius: 'var(--mantine-radius-lg)',
      }}
      className={`h-full flex flex-col overflow-hidden ${className ?? ''}`}
    >
      <div
        style={{ height: 48, background: 'var(--dd-surface)', borderBottom: '1px solid var(--dd-outline-variant)' }}
        className="flex flex-none items-center gap-2 px-4"
      >
        <span
          style={{ fontSize: '1.125rem', letterSpacing: '-0.01em', lineHeight: 1.2, color: 'var(--mantine-color-text)' }}
          className="min-w-0 flex-1 truncate font-bold"
        >
          {title}
        </span>
        {actions}
      </div>
      <div className="flex-1 min-h-0 overflow-auto">{children}</div>
    </div>
  );
}
