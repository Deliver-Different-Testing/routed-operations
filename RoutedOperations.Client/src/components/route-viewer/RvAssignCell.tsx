import { isValidElement, useEffect, useRef, useState, type ReactNode } from 'react';
import { UserPlus } from 'lucide-react';
import { Box, Combobox, Loader, TextInput, useCombobox } from '@mantine/core';
import { ActionButton } from '../common/ActionButton';
import { Icon } from '../common/icon/Icon';
import { routeViewerService } from '../../services/routeViewerService';
import { courierPickerLabel } from './AssignRouteDialog';
import classes from './RvAssignCell.module.css';

// Clickable Courier cell for the Route Viewer run lists and the Job Detail
// Courier card (George 2026-12-16: an operator clicked the empty Courier
// "-" cell, nothing happened, and they thought assigning was broken).
//
// Steve + George 2026-12-17: a click on the cell always assigns a COURIER,
// the same way despatchweb does (job-list CourierCell.tsx). Agents and
// Network Partners are assigned only through the right-click Assign Route
// dialog. So, like CourierCell:
// - empty: an "Assign" chip (UserPlus) whose wrapper fills the cell;
// - click: the cell swaps to an inline courier search (autofocus, min 1
//   char, numeric input narrows to codes starting with the typed digits);
// - picking an option assigns at once (no dialog, no confirm), the cell
//   goes back to normal when `onPick` settles;
// - Escape (focus back to the chip) or a blur outside the cell cancels.
// Deliberate extension: an assigned name is a link that opens the same
// picker to re-assign (despatchweb shows plain text there).
//
// Clicks stop propagation so the row's select / multi-select toggle does
// not also fire. Right-click still bubbles to the row menu.

/** The courier picked in the inline search. */
export interface PickedCourier {
  courierId: number;
  code: string | null;
  name: string;
  /** Picker label, `Name (CODE)`; also the name in the assign summary. */
  label: string;
}

interface Props {
  /** Assigned content (name, code...). Empty = the Assign chip. */
  children?: ReactNode;
  /** Omitted = not clickable: assigned content shows as plain text, an
   *  empty cell shows `empty`. Called with the picked courier; the picker
   *  stays (disabled) until the returned promise settles, so the caller's
   *  request cannot be fired twice. */
  onPick?: (courier: PickedCourier) => Promise<void> | void;
  /** What an empty, non-clickable cell shows. */
  empty?: ReactNode;
}

const TITLE = 'Assign courier';

/** Visible text of the assigned content, for the link's aria-label (the
 *  title alone would hide who is assigned from screen readers). */
function textOf(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return '';
}

/** Numeric input is treated as a courier code, so results are narrowed to
 *  codes that start with what was typed (the server matches the term
 *  anywhere, which for a number is almost never what the dispatcher meant).
 *  Copied from despatchweb CourierCell.searchCouriers; "#3" counts as 3. */
export function narrowByTypedCode<T extends { code: string | null }>(results: T[], term: string): T[] {
  const typedCode = term.replace(/^[#\s]+/, '').trim();
  if (!/^\d+$/.test(typedCode)) return results;
  const byCode = results.filter((r) => (r.code ?? '').startsWith(typedCode));
  return byCode.length > 0 ? byCode : results;
}

function CourierSearch({ onPick, onCancel }: {
  onPick: (courier: PickedCourier) => Promise<void> | void;
  onCancel: (viaKeyboard: boolean) => void;
}) {
  const combobox = useCombobox();
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<PickedCourier[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const tokenRef = useRef(0);
  const term = query.trim();

  // Debounced search with an anti-race token, like AssignRouteDialog.
  useEffect(() => {
    const token = ++tokenRef.current;
    if (term.length < 1) {
      setOptions([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const t = window.setTimeout(async () => {
      try {
        const results = await routeViewerService.searchCouriers(term);
        if (tokenRef.current !== token) return;
        setOptions(narrowByTypedCode(results, term).map((c) => ({
          courierId: c.courierId, code: c.code, name: c.name, label: courierPickerLabel(c),
        })));
      } catch {
        if (tokenRef.current === token) setOptions([]);
      } finally {
        if (tokenRef.current === token) setLoading(false);
      }
    }, 250);
    return () => window.clearTimeout(t);
  }, [term]);

  // Enter picks the top match without arrowing down to it first.
  useEffect(() => {
    if (options.length > 0) combobox.selectFirstOption();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options]);

  const submit = async (value: string) => {
    const picked = options.find((o) => String(o.courierId) === value);
    if (!picked || busyRef.current) return; // a second pick while in flight is ignored
    busyRef.current = true;
    setBusy(true);
    combobox.closeDropdown();
    try {
      await onPick(picked);
    } catch {
      // The caller toasts its own errors; the cell just goes back to normal.
    } finally {
      busyRef.current = false;
      setBusy(false);
      onCancel(false);
    }
  };

  return (
    <Box
      className={classes.search}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={(e: React.FocusEvent<HTMLDivElement>) => {
        // Focus moves inside the cell, or a pick in flight, keep it open.
        if (busyRef.current || e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        onCancel(false);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation(); // The row and the page both listen for Escape.
        if (!busyRef.current) onCancel(true);
      }}
    >
      {/* The dropdown is not tied to the cell width: in a narrow Run List
          cell that put one word per line. It sizes to its options between
          the CSS min and max, opens from the cell's left edge, and the flip +
          shift middlewares set explicitly here keep it inside the viewport.
          The options list has its own height cap (.options) and scrolls. */}
      <Combobox
        store={combobox}
        onOptionSubmit={(v) => { void submit(v); }}
        withinPortal
        width="max-content"
        position="bottom-start"
        middlewares={{ flip: true, shift: { padding: 8 } }}
      >
        <Combobox.Target>
          <TextInput
            size="xs"
            autoFocus
            aria-label="Search courier"
            placeholder="Search couriers..."
            value={query}
            disabled={busy}
            onChange={(e) => {
              setQuery(e.currentTarget.value);
              combobox.openDropdown();
            }}
            onFocus={() => combobox.openDropdown()}
            rightSection={loading || busy ? <Loader size={12} /> : null}
          />
        </Combobox.Target>
        <Combobox.Dropdown className={classes.dropdown} hidden={term.length < 1 || busy}>
          <Combobox.Options className={classes.options}>
            {options.length > 0
              ? options.map((o) => (
                <Combobox.Option key={o.courierId} value={String(o.courierId)}>{o.label}</Combobox.Option>
              ))
              : <Combobox.Empty>{loading ? 'Searching...' : 'No matching couriers.'}</Combobox.Empty>}
          </Combobox.Options>
        </Combobox.Dropdown>
      </Combobox>
    </Box>
  );
}

export function RvAssignCell({ children, onPick, empty = '-' }: Props) {
  const [searching, setSearching] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(false);

  // Cancelling with the keyboard hands the keyboard back: the chip / link
  // only exists once the picker is gone, so the focus move waits for it.
  useEffect(() => {
    if (searching || !restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    triggerRef.current?.focus();
  }, [searching]);

  const hasValue = children != null && children !== false && children !== '';
  if (!onPick) return <>{hasValue ? children : empty}</>;

  if (searching) {
    return (
      <CourierSearch
        onPick={onPick}
        onCancel={(viaKeyboard) => {
          restoreFocusRef.current = viaKeyboard;
          setSearching(false);
        }}
      />
    );
  }

  const open = (e: React.MouseEvent) => {
    e.stopPropagation(); // Don't trigger the row click (select / toggle).
    setSearching(true);
  };

  if (!hasValue) {
    return (
      <Box className={classes.fill} onClick={open}>
        <ActionButton
          ref={triggerRef}
          size="sm"
          className={classes.chip}
          title={TITLE}
          aria-label={TITLE}
          leftSection={<Icon lucide={UserPlus} size={14} />}
        >
          Assign
        </ActionButton>
      </Box>
    );
  }

  return (
    <button
      ref={triggerRef}
      type="button"
      className={classes.link}
      title={TITLE}
      aria-label={textOf(children) ? `${TITLE}: ${textOf(children)}` : TITLE}
      onClick={open}
    >
      {children}
    </button>
  );
}
