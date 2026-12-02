import { useEffect, useMemo, useRef, useState } from 'react';
import { clientsService, type ClientDto } from '../../../services/clientsService';
import { Anchor, TextInput, Box, Group, Text, Loader } from '@mantine/core';
import classes from './ClientTypeahead.module.css';
interface Props {
  value: ClientDto | null;
  onChange: (client: ClientDto | null) => void;
  placeholder?: string;
  autoFocus?: boolean;
  disabled?: boolean;
}

/**
 * ClientTypeahead - controlled client picker used at Step 1 of the New
 * Import wizard. Mirrors the AngularJS ui-select in homeView.html: three-
 * character minimum before hitting /clients/search, 300 ms debounce, top
 * 20 results, format `<code> - <name>`.
 *
 * The parent owns the selected client so wiping it on Reset just calls
 * onChange(null). No cache on this side - the server-side query is fast
 * enough and the operator's search string is usually 3-5 chars.
 */
export function ClientTypeahead({
  value,
  onChange,
  placeholder = 'Search clients (min 3 characters)...',
  autoFocus,
  disabled,
}: Props) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ClientDto[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!containerRef.current) return;
      if (!containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [open]);

  // Debounced server search after 3+ chars.
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 3) {
      setResults([]);
      setError(null);
      setIsSearching(false);
      return;
    }
    setIsSearching(true);
    setError(null);
    const controller = new AbortController();
    const handle = window.setTimeout(async () => {
      try {
        const { response } = await clientsService.search(trimmed);
        if (controller.signal.aborted) return;
        setResults((response.clients ?? []).slice(0, 20));
      } catch (e) {
        if (controller.signal.aborted) return;
        setError((e as Error).message);
        setResults([]);
      } finally {
        if (!controller.signal.aborted) setIsSearching(false);
      }
    }, 300);
    return () => {
      controller.abort();
      window.clearTimeout(handle);
    };
  }, [query]);

  const displayValue = useMemo(() => {
    if (open) return query;
    if (value) return `${value.code} - ${value.name}`;
    return '';
  }, [open, query, value]);

  return (
    <Box ref={containerRef} pos="relative">
      <label className={classes.label1}>
        Client
      </label>
      <TextInput ref={inputRef} type="text" autoFocus={autoFocus} disabled={disabled} value={displayValue} placeholder={placeholder} onFocus={() => {
          setOpen(true);
          setQuery(value ? '' : query);
        }} onChange={(e) => {
          if (!open) setOpen(true);
          setQuery(e.target.value);
        }} aria-autocomplete="list" aria-expanded={open} aria-haspopup="listbox" size="sm" w="100%" />
      {value && !open && (
        <Anchor
          component="button"
          type="button"
          size="xs"
          c="dimmed"
          onClick={() => {
            onChange(null);
            setQuery('');
            inputRef.current?.focus();
          }}
          pos="absolute" right={8} top={32}
          aria-label="Clear selected client"
        >
          Clear
        </Anchor>
      )}
      {open && (
        <Box pos="absolute" mt={4} w="100%" bd="1px solid var(--dd-outline-variant)" bdrs="sm" mah={256} className={classes.box1}>
          {query.trim().length < 3 && (
            <Box px="sm" py={8} fz="xs" className={classes.box2}>
              Type at least 3 characters to search clients.
            </Box>
          )}
          {isSearching && (
            <Group gap={8} wrap="nowrap" px="sm" py={8} fz="xs" className={classes.box2}>
              <Loader size={12} />
              Searching...
            </Group>
          )}
          {error && (
            <Box px="sm" py={8} fz="xs" c="red">Search failed: {error}</Box>
          )}
          {!isSearching && !error && query.trim().length >= 3 && results.length === 0 && (
            <Box px="sm" py={8} fz="xs" className={classes.box2}>No matching clients.</Box>
          )}
          <ul role="listbox">
            {results.map((c) => (
              <li
                key={c.id}
                role="option"
                aria-selected={value?.id === c.id}
                onMouseDown={(e) => {
                  // Use mousedown so the pick happens before the input blurs.
                  e.preventDefault();
                  onChange(c);
                  setQuery('');
                  setOpen(false);
                }}
                className={`${classes.el1} ${ value?.id === c.id ? classes.el2 : '' }`}
              >
                <Text component="span" fw={500} className={classes.text1}>{c.code}</Text>
                <Text component="span" className={classes.box2}> - </Text>
                <Text component="span" className={classes.text1}>{c.name}</Text>
              </li>
            ))}
          </ul>
        </Box>
      )}
    </Box>
  );
}
