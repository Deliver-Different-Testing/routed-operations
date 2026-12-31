import { forwardRef, useEffect, useId, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Button, Checkbox, Combobox, Group, Loader, Pill, PillsInput, Text, useCombobox } from '@mantine/core';
import { pickSummary, toggleAllShown } from './checkMultiSelectLogic';

// One searchable multi-select for the list filters and modals (rule 4): a
// search box, a tick box per row, "Select all" and "Clear" acting on the rows
// the search shows, and the picks summarised as "A, B +3". The input is the
// combobox, so test ids, accessible names and keyboard use match Mantine's
// MultiSelect (arrows, Enter toggles, Esc closes, Backspace drops the last pick).
// Tab from the input moves to Select all / Clear; Esc there closes and returns
// focus to the input.

export interface CheckOption {
  value: string;
  label: string;
  /** Text used in the summary; defaults to label. */
  summary?: string;
  disabled?: boolean;
}

interface Props {
  data: CheckOption[];
  value: string[];
  onChange: (values: string[]) => void;
  placeholder?: string;
  'aria-label': string;
  'data-testid'?: string;
  size?: 'xs' | 'sm';
  w?: number | string;
  disabled?: boolean;
  /** Controlled search. Without it the component keeps its own. */
  searchValue?: string;
  onSearchChange?: (s: string) => void;
  /** The caller already filtered `data` by the search (server search). */
  serverFiltered?: boolean;
  /** "Select all" by default; "Select all shown" when the list is a page. */
  selectAllLabel?: string;
  nothingFoundMessage?: ReactNode;
  loading?: boolean;
  onDropdownOpen?: () => void;
  onDropdownClose?: () => void;
  /** Rows Select all / Clear act on; defaults to the rows shown. */
  bulkRows?: ReadonlyArray<CheckOption>;
  /** Select all stays off until a search is typed (paged lists). */
  selectAllNeedsSearch?: boolean;
  /** Extra aria-describedby id(s) from the caller. */
  describedBy?: string;
}

export const CheckMultiSelect = forwardRef<HTMLInputElement, Props>(function CheckMultiSelect(
  {
    data,
    value,
    onChange,
    placeholder,
    'aria-label': ariaLabel,
    'data-testid': testId,
    size = 'sm',
    w,
    disabled = false,
    searchValue,
    onSearchChange,
    serverFiltered = false,
    selectAllLabel = 'Select all',
    nothingFoundMessage = 'Nothing matches.',
    loading = false,
    onDropdownOpen,
    onDropdownClose,
    bulkRows,
    selectAllNeedsSearch = false,
    describedBy,
  },
  ref,
) {
  const [ownSearch, setOwnSearch] = useState('');
  const search = searchValue ?? ownSearch;
  const setSearch = (s: string) => {
    if (onSearchChange) onSearchChange(s);
    else setOwnSearch(s);
  };
  const combobox = useCombobox({
    onDropdownOpen: () => onDropdownOpen?.(),
    onDropdownClose: () => {
      combobox.resetSelectedOption();
      onDropdownClose?.();
    },
  });

  const shown = useMemo(() => {
    const t = search.trim().toLowerCase();
    if (serverFiltered || !t) return data;
    return data.filter((o) => o.label.toLowerCase().includes(t));
  }, [data, search, serverFiltered]);

  const bulk = bulkRows ?? shown;
  const canSelectAll =
    (!selectAllNeedsSearch || search.trim() !== '') && bulk.some((o) => !o.disabled && !value.includes(o.value));
  const canClear = bulk.some((o) => !o.disabled && value.includes(o.value));

  const byValue = useMemo(() => new Map(data.map((o) => [o.value, o])), [data]);
  const summary = pickSummary(value.map((v) => byValue.get(v)?.summary ?? byValue.get(v)?.label ?? v));
  const lockedValue = (v: string) => byValue.get(v)?.disabled ?? false;

  const toggle = (v: string) => {
    if (lockedValue(v)) return;
    onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  };

  // Input element, shared with the caller's ref.
  const inputEl = useRef<HTMLInputElement | null>(null);
  const setInputRef = (el: HTMLInputElement | null) => {
    inputEl.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) ref.current = el;
  };
  const dropdownRef = useRef<HTMLDivElement>(null);
  const skipOpen = useRef(false);
  const inDropdown = (n: EventTarget | null) => n instanceof Node && !!dropdownRef.current?.contains(n);
  const closeAll = () => {
    combobox.closeDropdown();
    setSearch('');
  };
  // Close and put focus back on the input without reopening.
  const backToInput = () => {
    closeAll();
    skipOpen.current = true;
    inputEl.current?.focus();
  };
  const bulkButtons = () =>
    [...(dropdownRef.current?.querySelectorAll<HTMLButtonElement>('button[data-bulk]') ?? [])].filter((b) => !b.disabled);
  const onBulkKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      backToInput();
    } else if (e.key === 'Tab') {
      const btns = bulkButtons();
      const i = btns.indexOf(e.currentTarget);
      if (e.shiftKey && i <= 0) {
        e.preventDefault();
        inputEl.current?.focus();
      } else if (!e.shiftKey && i === btns.length - 1) {
        e.preventDefault();
        backToInput();
      }
    }
  };
  const onBulkBlur = (e: FocusEvent<HTMLButtonElement>) => {
    if (inDropdown(e.relatedTarget) || e.relatedTarget === inputEl.current) return;
    // The button turned off under focus (everything picked or cleared):
    // keep the list open and move focus to the other button or the input.
    if (e.currentTarget.disabled) {
      (bulkButtons()[0] ?? inputEl.current)?.focus();
      return;
    }
    closeAll();
  };

  // Mantine owns aria-describedby on the field, so set it here: the caller's
  // id plus the picks summary.
  const summaryId = useId();
  const hasSummary = value.length > 0 && search === '';
  const describedByIds = [describedBy, hasSummary ? summaryId : undefined].filter(Boolean).join(' ');
  useEffect(() => {
    const el = inputEl.current;
    if (!el) return;
    if (describedByIds) el.setAttribute('aria-describedby', describedByIds);
    else el.removeAttribute('aria-describedby');
  });

  const clearable = value.length > 0 && !disabled;
  const rightSection = loading ? (
    <Loader size={12} />
  ) : clearable ? (
    <Combobox.ClearButton
      aria-label="Clear selection"
      onClear={() => {
        onChange(value.filter(lockedValue));
        setSearch('');
      }}
    />
  ) : (
    <Combobox.Chevron size={size} />
  );

  return (
    <Combobox store={combobox} onOptionSubmit={toggle} withinPortal size={size}>
      <Combobox.DropdownTarget>
        <PillsInput
          size={size}
          w={w}
          disabled={disabled}
          rightSection={rightSection}
          rightSectionPointerEvents={clearable ? 'all' : 'none'}
          onClick={() => !disabled && combobox.openDropdown()}
        >
          <Pill.Group style={{ flexWrap: 'nowrap', minWidth: 0 }}>
            {hasSummary && (
              <Text
                span
                id={summaryId}
                fz={size}
                title={summary.full}
                data-testid={testId ? `${testId}-summary` : undefined}
                style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0, flexShrink: 1 }}
              >
                {summary.text}
              </Text>
            )}
            <Combobox.EventsTarget withExpandedAttribute>
              <PillsInput.Field
                ref={setInputRef}
                aria-label={ariaLabel}
                data-testid={testId}
                placeholder={value.length === 0 ? placeholder : undefined}
                value={search}
                disabled={disabled}
                style={value.length > 0 && search === '' ? { minWidth: 24, flex: '1 0 24px' } : undefined}
                onFocus={() => {
                  if (skipOpen.current) skipOpen.current = false;
                  else if (!disabled) combobox.openDropdown();
                }}
                onBlur={(e) => {
                  if (!inDropdown(e.relatedTarget)) closeAll();
                }}
                onChange={(e) => {
                  setSearch(e.currentTarget.value);
                  combobox.resetSelectedOption();
                  combobox.openDropdown();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Tab' && !e.shiftKey && combobox.dropdownOpened) {
                    const first = bulkButtons()[0];
                    if (first) {
                      e.preventDefault();
                      first.focus();
                    }
                    return;
                  }
                  if (e.key === 'Backspace' && search.length === 0 && value.length > 0) {
                    const last = value[value.length - 1];
                    if (!lockedValue(last)) onChange(value.slice(0, -1));
                  }
                }}
              />
            </Combobox.EventsTarget>
          </Pill.Group>
        </PillsInput>
      </Combobox.DropdownTarget>

      <Combobox.Dropdown hidden={disabled} ref={dropdownRef}>
        <Group justify="space-between" gap={4} px={4} pt={2} pb={4} wrap="nowrap">
          <Button
            variant="subtle"
            size="compact-xs"
            data-bulk
            disabled={!canSelectAll}
            onMouseDown={(e) => e.preventDefault()}
            onKeyDown={onBulkKeyDown}
            onBlur={onBulkBlur}
            onClick={() => onChange(toggleAllShown(value, bulk, true))}
          >
            {selectAllLabel}
          </Button>
          <Button
            variant="subtle"
            size="compact-xs"
            color="gray"
            data-bulk
            disabled={!canClear}
            onMouseDown={(e) => e.preventDefault()}
            onKeyDown={onBulkKeyDown}
            onBlur={onBulkBlur}
            onClick={() => onChange(toggleAllShown(value, bulk, false))}
          >
            Clear
          </Button>
        </Group>
        <Combobox.Options aria-label={ariaLabel} mah={260} style={{ overflowY: 'auto' }}>
          {shown.length === 0 ? (
            <Combobox.Empty>{nothingFoundMessage}</Combobox.Empty>
          ) : (
            shown.map((o) => {
              const checked = value.includes(o.value);
              return (
                <Combobox.Option key={o.value} value={o.value} disabled={o.disabled} active={checked} aria-selected={checked}>
                  <Group gap={8} wrap="nowrap">
                    <Checkbox
                      size="xs"
                      checked={checked}
                      disabled={o.disabled}
                      onChange={() => {}}
                      tabIndex={-1}
                      aria-hidden
                      style={{ pointerEvents: 'none' }}
                    />
                    <span>{o.label}</span>
                  </Group>
                </Combobox.Option>
              );
            })
          )}
        </Combobox.Options>
      </Combobox.Dropdown>
    </Combobox>
  );
});
