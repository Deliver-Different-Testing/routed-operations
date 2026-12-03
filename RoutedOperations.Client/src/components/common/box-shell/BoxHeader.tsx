/**
 * Thin adapter that maps a Job Search box's metadata (Material Symbols
 * glyph name, title, refresh + collapse handlers) onto the shared
 * `PanelHeader` so the boxes pick up the same gradient hero header used
 * by Recurring Jobs, Overview, Task Dashboard, etc.
 */

import React, {useEffect, useRef} from 'react';
import {ActionIcon, Box, Tooltip} from '@mantine/core';
import {EyeOff, GripVertical, RefreshCw} from 'lucide-react';
import { Icon } from '../icon/Icon';
import {PanelHeader} from '../PanelHeader';
import {PANEL_ICON_CLASS, RoIcon, type RoIconName} from '../RoIcon';

const PANEL_CONTROL_GLYPH_SIZE = 16;
const PANEL_CONTROL_HEIGHT = 28;

export interface BoxHeaderProps {
    /** Routed Operations icon name. */
    icon: RoIconName;
    title: string;
    subtitle?: string;
    locked?: boolean;
    showRefresh?: boolean;
    /** Show a drag-handle affordance on the right (custom layouts only). */
    showDragHandle?: boolean;
    /** Show a hide-panel affordance next to the drag handle (custom layouts, when the user hasn't turned it off). */
    showHideButton?: boolean;
    /** Hide this panel from the current layout. */
    onHide?: () => void;
    /** Pointer-down on the drag handle begins a pointer drag. Leave undefined to disable drag. */
    onGrab?: (event: React.PointerEvent<HTMLElement>) => void;
    onRefresh?: () => void;
    /** Keyboard reorder: move this panel up among its visible siblings. Undefined at the top. */
    onMoveUp?: () => void;
    /** Keyboard reorder: move this panel down among its visible siblings. Undefined at the bottom. */
    onMoveDown?: () => void;
    /**
     * Re-focus the drag handle on mount. Reordering bumps the layout version,
     * which remounts the panel tree and drops focus - the shell sets this on the
     * moved panel so keyboard reordering can continue without re-tabbing.
     */
    focusHandleOnMount?: boolean;
    /** Called once the handle has been re-focused, so the shell can clear its pending flag. */
    onHandleFocused?: () => void;
    rightSlot?: React.ReactNode;
    /**
     * Ref callback for a per-card header slot DOM node. A box body can render its
     * own header controls into this node via `createPortal`, keeping the control's
     * state local while it visually lives in the gradient header. The node uses
     * `display: contents` so an empty slot adds no spacing and portaled controls
     * sit naturally alongside the refresh/collapse/drag actions.
     */
    headerSlotRef?: (el: HTMLElement | null) => void;
}

/*
 * Both buttons share the panel bar with the other Mantine controls, so they take
 * the bar's own metrics and hover behaviour from `panel-controls` rather than
 * choosing their own - grows on hover instead of a background wash (see
 * `panelControlTokens`); the box is a plain size.
 */
const actionButtonProps = {
    variant: 'subtle' as const,
    color: 'gray' as const,
    radius: 'xl' as const,
    w: PANEL_CONTROL_HEIGHT,
    h: PANEL_CONTROL_HEIGHT,
};

export const BoxHeader: React.FC<BoxHeaderProps> = ({
    icon,
    title,
    subtitle,
    locked,
    showRefresh,
    showDragHandle,
    showHideButton,
    onHide,
    onGrab,
    onRefresh,
    onMoveUp,
    onMoveDown,
    focusHandleOnMount,
    onHandleFocused,
    rightSlot,
    headerSlotRef,
}) => {
    // Subtitle (typically the selected jobNo) lives in the title itself so
    // it picks up PanelHeader's existing truncation + contrast handling.
    const composedTitle = subtitle ? `${title} · ${subtitle}` : title;

    const dragHandleRef = useRef<HTMLButtonElement>(null);

    // Restore focus to the handle after a reorder remounts the panel tree.
    useEffect(() => {
        if (focusHandleOnMount) {
            dragHandleRef.current?.focus();
            onHandleFocused?.();
        }
        // Mount-only: focusHandleOnMount reflects the moved panel at mount time.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const handleReorderKeyDown = (event: React.KeyboardEvent) => {
        if (event.key === 'ArrowUp' && onMoveUp) {
            event.preventDefault();
            event.stopPropagation();
            onMoveUp();
        } else if (event.key === 'ArrowDown' && onMoveDown) {
            event.preventDefault();
            event.stopPropagation();
            onMoveDown();
        }
    };

    const action = (
        <>
            {headerSlotRef ? <span ref={headerSlotRef} style={{display: 'contents'}} /> : null}
            {rightSlot}
            {showRefresh && onRefresh ? (
                <Tooltip label="Refresh">
                    <ActionIcon {...actionButtonProps} onClick={onRefresh} aria-label="Refresh">
                        <Icon lucide={RefreshCw} size={PANEL_CONTROL_GLYPH_SIZE} />
                    </ActionIcon>
                </Tooltip>
            ) : null}
            {showHideButton && onHide ? (
                <Tooltip label="Hide panel">
                    <ActionIcon {...actionButtonProps} onClick={onHide} aria-label={`Hide ${title}`}>
                        <Icon lucide={EyeOff} size={PANEL_CONTROL_GLYPH_SIZE} />
                    </ActionIcon>
                </Tooltip>
            ) : null}
            {showDragHandle ? (
                <Tooltip label="Drag, or use the arrow keys, to reorder">
                    <ActionIcon
                        {...actionButtonProps}
                        ref={dragHandleRef}
                        aria-label={`Reorder ${title} - use the up and down arrow keys`}
                        aria-roledescription="sortable"
                        onPointerDown={onGrab}
                        onKeyDown={handleReorderKeyDown}
                        opacity={0.85}
                        style={{cursor: 'grab', touchAction: 'none'}}
                    >
                        <Icon lucide={GripVertical} size={PANEL_CONTROL_GLYPH_SIZE} />
                    </ActionIcon>
                </Tooltip>
            ) : null}
        </>
    );

    return (
        <Box>
            <PanelHeader
                icon={<RoIcon name={icon} className={PANEL_ICON_CLASS} />}
                title={composedTitle}
                badge={locked ? 'LOCKED' : undefined}
                headingLevel={2}
                action={action}
            />
        </Box>
    );
};
