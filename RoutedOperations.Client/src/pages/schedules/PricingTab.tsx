import { useCallback, useEffect, useMemo, useState } from 'react';
import { LoadingState } from '../../components/common/LoadingState';
import { useToast } from '../../context/ToastContext';
import { useConfirm } from '../../context/ConfirmContext';
import {
  pricingService,
  type OfferedSpeed,
  type PackageRate,
  type PackageRates,
  type PricingBootstrap,
  type RateCell,
  type RateSpeedColumn,
  type Surcharge,
  type ZoneRateGrid,
} from '../../services/pricingService';
import { ClientPicker } from '../../components/common/ClientPicker';
import { Checkbox, NativeSelect, TextInput, Box, Group, Text, Table } from '@mantine/core';
import { Button } from '../../components/common/Button';
import styles from './PricingTab.module.css';
import { NoData } from '../../components/common/no-data';
import { Icon } from '../../components/common/icon/Icon';
import { MousePointerClick } from 'lucide-react';

type SubView = 'rates' | 'dimensions' | 'surcharges' | 'speeds';
const SUB_VIEWS: { key: SubView; label: string }[] = [
  { key: 'rates', label: 'Zone rates' },
  { key: 'dimensions', label: 'Dimensions' },
  { key: 'surcharges', label: 'Surcharges' },
  { key: 'speeds', label: 'Speeds' },
];

const money = (v: number | null | undefined) => (v == null ? '' : v.toFixed(2));

function parseMoney(text: string): { value: number | null; error: string | null } {
  const t = text.trim();
  if (!t) return { value: null, error: null };
  const n = Number(t.replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n)) return { value: null, error: `"${text}" is not a number.` };
  if (n < 0) return { value: null, error: 'A rate cannot be negative.' };
  return { value: n, error: null };
}

/**
 * Pricing tab (spec 3.3). A zone group and a client at the top, then four
 * sub-views: the zone rates grid, dimension bands, surcharges and which
 * speeds are offered.
 *
 * Two things on this screen are easy to misread, so both are stated on it
 * rather than left to be inferred.
 *
 *  * Zone rates inherit per cell: a client cell shows its own price in black,
 *    or the default greyed when it has none. Typing into a grey cell creates
 *    the override; clearing a black one removes it and the default shows
 *    through again.
 *  * Dimension bands fall back per item, not per cell. An item that one of
 *    the client's own bands covers is priced on that band; any other item
 *    uses the default bands (fncT_BulkZoneRate_WithLinehaul). The sub-view
 *    says which list is shown and states that rule.
 */
export function PricingTab() {
  const toast = useToast();
  const askConfirm = useConfirm();
  const [boot, setBoot] = useState<PricingBootstrap | null>(null);
  const [clientLabel, setClientLabel] = useState<string | null>(null);
  const [groupId, setGroupId] = useState<number | null>(null);
  const [clientId, setClientId] = useState<number | null>(null);
  const [view, setView] = useState<SubView>('rates');

  useEffect(() => {
    (async () => {
      try {
        const b = await pricingService.bootstrap();
        setBoot(b.response);
        if (b.response.groups.length > 0) setGroupId(b.response.groups[0].id);
      } catch (e) { toast.show((e as Error).message, 'error'); }
    })();
  }, [toast]);

  const group = boot?.groups.find((g) => g.id === groupId) ?? null;

  return (
    <Box className={styles.s1}>
      <Group gap={8} fz="xs">
        <label className={styles.s2}>Zone group</label>
        <NativeSelect className={styles.s3}
          value={groupId ?? ''}
          data-testid="pricing-group"
          onChange={(e) => setGroupId(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">Pick a zone group...</option>
          {(boot?.groups ?? []).map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}{g.depotName ? ` (${g.depotName})` : ''}
            </option>
          ))}
        </NativeSelect>
        <label className={styles.s4}>Client</label>
        <ClientPicker
          value={clientId}
          defaultLabel="Default"
          testId="pricing-client"
          onChange={(id, label) => { setClientId(id); setClientLabel(label); }}
        />
      </Group>

      <Group gap={2} align="stretch" wrap="nowrap" bdrs="var(--mantine-radius-card)" bd="1px solid var(--dd-outline-variant)" p={2} w="fit-content" className={styles.s5}>
        {SUB_VIEWS.map((v) => (
          <Button variant="neutral" size="sm" active={view === v.key}
            key={v.key}
            type="button"
            data-testid={`pricing-view-${v.key}`}
            onClick={() => setView(v.key)}
          >
            {v.label}
          </Button>
        ))}
      </Group>

      {view === 'rates' && (
        groupId == null
          ? <NoData compact icon={<Icon lucide={MousePointerClick} />} title="No zone group selected" message="Pick a zone group to see its rates." />
          : <ZoneRatesView groupId={groupId} clientId={clientId} groupHasDepot={group?.depotId != null} />
      )}
      {view === 'dimensions' && <DimensionsView clientId={clientId} />}
      {view === 'surcharges' && <SurchargesView clientId={clientId} />}
      {view === 'speeds' && <SpeedsView clientId={clientId} />}
    </Box>
  );
}

// ─── ZONE RATES ────────────────────────────────────────────────────────────

function ZoneRatesView({ groupId, clientId, groupHasDepot }: {
  groupId: number; clientId: number | null; groupHasDepot: boolean;
}) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const [grid, setGrid] = useState<ZoneRateGrid | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [speeds, setSpeeds] = useState<OfferedSpeed[]>([]);
  // Columns added here (UC #1106). Adding saves nothing: the row is written by
  // upsertZoneRate when a price is typed. They stay added across reloads so the
  // other zones keep their grey price, and are dropped on group or client change.
  const [added, setAdded] = useState<RateSpeedColumn[]>([]);
  useEffect(() => { setAdded([]); }, [groupId, clientId]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await pricingService.zoneRates(groupId, clientId);
      setGrid(res.response);
    } catch (e) { toast.show((e as Error).message, 'error'); setGrid(null); }
    finally { setLoading(false); }
  }, [groupId, clientId, toast]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    // A late answer for the previous client must not replace this one's.
    let stale = false;
    (async () => {
      try {
        const res = await pricingService.speeds(clientId);
        if (!stale) setSpeeds(res.response ?? []);
      } catch (e) {
        if (stale) return;
        toast.show((e as Error).message, 'error');
        setSpeeds([]);
      }
    })();
    return () => { stale = true; };
  }, [clientId, toast]);

  const cellAt = useMemo(() => {
    const m = new Map<string, RateCell>();
    for (const c of grid?.cells ?? []) m.set(`${c.zone}-${c.speedId}`, c);
    return m;
  }, [grid]);

  const columns = useMemo(() => {
    const own = grid?.speeds ?? [];
    return [...own, ...added.filter((a) => !own.some((s) => s.speedId === a.speedId))];
  }, [grid, added]);
  const addedIds = useMemo(() => new Set(added.map((a) => a.speedId)), [added]);

  const fallbackAt = useMemo(() => {
    const m = new Map<number, number>();
    for (const p of grid?.anySpeedPrices ?? []) m.set(p.zone, p.amount);
    return m;
  }, [grid]);

  // D1: every zone rated speed that is not already a column, offered ones
  // first (globally or for this client), then by name.
  const choices = useMemo(() => {
    const offered = (s: OfferedSpeed) => s.offeredGlobally || s.offeredForClient;
    return speeds
      .filter((s) => s.zoneRated && !columns.some((c) => c.speedId === s.speedId))
      .sort((a, b) => Number(offered(b)) - Number(offered(a)) || a.name.localeCompare(b.name))
      .map((s) => ({ ...s, offered: offered(s) }));
  }, [speeds, columns]);

  const addSpeed = (value: string) => {
    const s = speeds.find((x) => x.speedId === Number(value));
    if (s) setAdded((prev) => [...prev, { speedId: s.speedId, name: s.name }]);
  };

  const speedPicker = choices.length > 0 && (
    <NativeSelect w={220} size="xs"
      aria-label="Add a speed"
      data-testid="pricing-add-speed"
      value=""
      onChange={(e) => addSpeed(e.target.value)}
    >
      <option value="">Add a speed...</option>
      {choices.map((s) => (
        <option key={s.speedId} value={s.speedId}>
          {s.name}{s.offered ? ' (offered)' : ''}
        </option>
      ))}
    </NativeSelect>
  );

  /** Resolves false when the server refused the save, so the box can show
   *  the price that still applies (review N1: a refused clear left it empty). */
  const commit = async (zone: number, speedId: number, text: string): Promise<boolean> => {
    const parsed = parseMoney(text);
    if (parsed.error) { toast.show(parsed.error, 'error'); return true; }
    const key = `${zone}-${speedId}`;
    setBusy(key);
    try {
      await pricingService.upsertZoneRate({
        postcodeGroupId: groupId, zone, speedId, clientId,
        amount: parsed.value,
        courierPercentage: cellAt.get(key)?.courierPercentage ?? null,
      });
      await load();
      return true;
    } catch (e) { toast.show((e as Error).message, 'error'); return false; }
    finally { setBusy(null); }
  };

  const resetAll = async () => {
    if (clientId == null || grid == null) return;
    const ok = await askConfirm({
      title: 'Reset to default',
      message: `Remove all ${grid.overriddenCellCount} of ${grid.clientLabel}'s own prices in "${grid.postcodeGroupName}"? They will fall back to the default prices.`,
      confirmLabel: 'Reset',
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await pricingService.resetOverrides(groupId, clientId);
      toast.show(`${res.response} price${res.response === 1 ? '' : 's'} reset to default`, 'success');
      await load();
    } catch (e) { toast.show((e as Error).message, 'error'); }
  };

  if (loading) return <LoadingState>Loading rates...</LoadingState>;
  if (!grid) return null;

  if (columns.length === 0) {
    return (
      <Box className={styles.s6}>
        <Text component="p" fz="xs" fs="italic" className={styles.s2}>
          No prices on "{grid.postcodeGroupName}" yet.
          {!groupHasDepot && ' This group has no depot, and prices are still found by depot, so nothing can resolve to it until Phase 2 moves them onto the group.'}
          {speedPicker && ' Add a speed to start pricing its zones.'}
        </Text>
        {speedPicker}
      </Box>
    );
  }

  const showsFallback = columns.some((s) => addedIds.has(s.speedId)) && fallbackAt.size > 0;

  return (
    <Box className={styles.s6}>
      <Group gap={8}>
        <Text component="p" className={styles.s7}>
          {grid.postcodeGroupName}
          {grid.depotName && <Text component="span" className={styles.s2}> - {grid.depotName}</Text>}
          {' '}- prices for <Text component="span" fw={500}>{grid.clientLabel}</Text>
        </Text>
        {clientId != null && (
          <>
            <Text
              data-testid="pricing-override-chip"
              component="span" display="inline-flex" px={6} py={2} fw={500} className={styles.s8}
            >
              {grid.overriddenCellCount === 0
                ? 'No prices of their own'
                : `Differs from default: ${grid.overriddenCellCount} cell${grid.overriddenCellCount === 1 ? '' : 's'}`}
            </Text>
            {grid.overriddenCellCount > 0 && (
              <Button variant="ghost" size="sm" type="button" onClick={resetAll}>
                Reset all to default
              </Button>
            )}
          </>
        )}
        {speedPicker}
      </Group>

      {grid.resolvedByDepot && (
        <Text component="p" className={styles.s9}>
          These prices are still stored against the{' '}
          {grid.depotName ? `${grid.depotName} depot` : 'depot'} rather than against this zone
          group. Editing one moves it onto the group.
        </Text>
      )}

      <Box bdrs="var(--mantine-radius-card)" bd="1px solid var(--dd-outline-variant)" className={styles.s10}>
        <Table className={styles.s11} data-testid="pricing-grid">
          <Table.Thead className={styles.s12}>
            <Table.Tr className={styles.s13}>
              <Table.Th className={styles.s14}>Zone</Table.Th>
              {columns.map((s) => (
                <Table.Th key={s.speedId} className={styles.s15}>
                  {s.name}
                </Table.Th>
              ))}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {grid.zones.map((zone) => (
              <Table.Tr key={zone} className={styles.s16}>
                <Table.Td className={styles.s17}>
                  Zone {zone}
                </Table.Td>
                {columns.map((s) => {
                  const cell = cellAt.get(`${zone}-${s.speedId}`);
                  return (
                    <Table.Td key={s.speedId} className={styles.s18}>
                      <RateInput
                        zone={zone}
                        speedId={s.speedId}
                        speedName={s.name}
                        cell={cell ?? null}
                        fallback={addedIds.has(s.speedId) && cell?.amount == null ? fallbackAt.get(zone) ?? null : null}
                        showingClient={clientId != null}
                        busy={busy === `${zone}-${s.speedId}`}
                        onCommit={commit}
                      />
                    </Table.Td>
                  );
                })}
              </Table.Tr>
            ))}
            <Table.Tr className={styles.s19}>
              <Table.Td className={styles.s20}>
                Courier %
              </Table.Td>
              {columns.map((s) => {
                // One figure per column: the courier percentage is set per
                // cell in the data but is in practice the same down a column,
                // so a footer reading several different values says so rather
                // than picking one.
                const inColumn = grid.zones
                  .map((z) => cellAt.get(`${z}-${s.speedId}`)?.courierPercentage)
                  .filter((v): v is number => v != null);
                const distinct = [...new Set(inColumn)];
                return (
                  <Table.Td key={s.speedId} className={styles.s21}>
                    {distinct.length === 0 ? '-'
                      : distinct.length === 1 ? `${distinct[0]}%`
                        : <span title={distinct.join(', ')}>{distinct.length} values</span>}
                  </Table.Td>
                );
              })}
            </Table.Tr>
          </Table.Tbody>
        </Table>
      </Box>

      {clientId != null && (
        <Text component="p" fs="italic" className={styles.s7}>
          Grey is the default price this client inherits. Typing over it creates their own price;
          clearing the box removes it and the default applies again.
        </Text>
      )}

      {showsFallback && (
        <Text component="p" fs="italic" className={styles.s7} data-testid="any-speed-note">
          A grey price in a new speed column is the any-speed price that rates this zone today.
          {clientId == null
            ? ' Typing a price replaces it for this zone group, including the size-specific prices. Clients with their own price keep it.'
            : ' Typing a price replaces it for this client in this zone group, including the size-specific prices.'}
        </Text>
      )}
    </Box>
  );
}

/** `fallback` is the any-speed price shown grey in an unpriced cell of an
 *  added column (D3). It is only a placeholder: the draft stays empty, so a
 *  blur never sends it and it is never read as an existing price. */
function RateInput({ zone, speedId, speedName, cell, fallback, showingClient, busy, onCommit }: {
  zone: number;
  speedId: number;
  speedName: string;
  cell: RateCell | null;
  fallback: number | null;
  showingClient: boolean;
  busy: boolean;
  onCommit: (zone: number, speedId: number, text: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(money(cell?.amount));
  useEffect(() => { setDraft(money(cell?.amount)); }, [cell?.amount]);
  const inherited = showingClient && (cell?.inherited ?? true);
  return (
    <Text component="span" display="inline-flex" className={styles.s22}>
      {showingClient && !inherited && cell?.amount != null && (
        <Text component="span" w={6} h={6} className={styles.s23} title="This client's own price" />
      )}
      <TextInput
        type="text"
        value={draft}
        disabled={busy}
        data-testid={`rate-${zone}-${speedId}`}
        aria-label={`${speedName} price for zone ${zone}`}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft === money(cell?.amount)) return;
          void onCommit(zone, speedId, draft).then((saved) => { if (!saved) setDraft(money(cell?.amount)); });
        }}
        placeholder={fallback != null ? money(fallback) : '-'}
        title={fallback != null ? 'Any-speed price used today. Type a price to set one for this speed.' : undefined}
        size="xs" w={80} styles={{ input: { textAlign: 'right', fontVariantNumeric: 'tabular-nums', ...(inherited ? { color: 'var(--mantine-color-dimmed)' } : { color: 'var(--mantine-color-text)', fontWeight: 500 }) } }}
      />
    </Text>
  );
}

// ─── DIMENSIONS ────────────────────────────────────────────────────────────

interface BandForm {
  id: number | null;
  setId: number | null;
  name: string;
  fromCubic: string;
  toCubic: string;
  fromWeight: string;
  toWeight: string;
  rate: string;
}

/** Mirrors PricingService.ValidateBand (D7), same order and wording, so most
 *  mistakes are caught before a round trip. The server still checks, and is
 *  the only one that can see an overlap with another band. */
function validateBand(f: BandForm): string | null {
  const t = (s: string) => s.trim();
  // Plain decimals only: Number() also reads 0x10 and 1e2.
  const toNumber = (text: string) => (/^-?(\d+\.?\d*|\.\d+)$/.test(text) ? Number(text) : NaN);
  const fits = (text: string, whole: number, places: number, label: string): string | null => {
    const n = toNumber(text);
    if (!Number.isFinite(n)) return `${label} is not a number.`;
    if (n < 0) return `${label} cannot be negative.`;
    const frac = text.includes('.') ? text.split('.')[1].replace(/0+$/, '') : '';
    if (frac.length > places) return `${label} can have at most ${places} decimal places.`;
    if (n >= 10 ** whole) return `${label} has to be below ${10 ** whole}.`;
    return null;
  };
  if (t(f.name).length > 30) return 'A band name can be at most 30 characters.';
  if (!t(f.fromCubic) || !t(f.toCubic)) return 'A band needs a cubic from and a cubic to.';
  const cubic = fits(t(f.fromCubic), 6, 2, 'Cubic from') ?? fits(t(f.toCubic), 6, 2, 'Cubic to');
  if (cubic) return cubic;
  if (Number(t(f.fromCubic)) >= Number(t(f.toCubic))) return 'The cubic band has to start below where it ends.';
  if (!t(f.fromWeight) !== !t(f.toWeight)) return 'Give both weight from and weight to, or leave both empty.';
  if (t(f.fromWeight)) {
    const weight = fits(t(f.fromWeight), 4, 2, 'Weight from') ?? fits(t(f.toWeight), 4, 2, 'Weight to');
    if (weight) return weight;
    if (Number(t(f.fromWeight)) >= Number(t(f.toWeight))) return 'The weight band has to start below where it ends.';
  }
  const rate = toNumber(t(f.rate));
  if (!t(f.rate) || !Number.isFinite(rate) || rate <= 0) return 'The cubic rate has to be above 0.';
  return fits(t(f.rate), 1, 4, 'Cubic rate');
}

function DimensionsView({ clientId }: { clientId: number | null }) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const [data, setData] = useState<PackageRates | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await pricingService.packageRates(clientId);
      setData(res.response);
    } catch (e) { toast.show((e as Error).message, 'error'); setData(null); }
    finally { setLoading(false); }
  }, [clientId, toast]);
  useEffect(() => { void load(); }, [load]);

  const remove = async (id: number) => {
    const ok = await askConfirm({
      title: 'Delete band',
      message: 'Delete this dimension band? Jobs falling in it will then use whichever band does cover them, or none.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await pricingService.deletePackageRate(id);
      toast.show('Band deleted', 'success');
      await load();
    } catch (e) { toast.show((e as Error).message, 'error'); }
  };

  const [form, setForm] = useState<BandForm | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => { setForm(null); setFormError(null); }, [clientId]);

  const openForm = (r: PackageRate | null) => {
    const s = (v: number | null | undefined) => (v == null ? '' : String(v));
    setFormError(null);
    setForm(r == null
      ? { id: null, setId: null, name: '', fromCubic: '', toCubic: '', fromWeight: '', toWeight: '', rate: '' }
      : {
        id: r.id, setId: r.setId, name: r.name ?? '',
        fromCubic: s(r.fromCubic), toCubic: s(r.toCubic),
        fromWeight: s(r.fromWeight), toWeight: s(r.toWeight), rate: s(r.cubicRate),
      });
  };

  const save = async () => {
    if (!form) return;
    const error = validateBand(form);
    setFormError(error);
    if (error) return;
    const num = (t: string) => (t.trim() ? Number(t.trim()) : null);
    setSaving(true);
    try {
      // An edit keeps the stored ClientId and SetId on the server (D6); a new
      // band belongs to the client in view, so the first one starts its own list.
      await pricingService.upsertPackageRate({
        id: form.id, clientId, setId: form.setId,
        name: form.name.trim() || null,
        fromCubic: num(form.fromCubic), toCubic: num(form.toCubic),
        fromWeight: num(form.fromWeight), toWeight: num(form.toWeight),
        cubicRate: Number(form.rate.trim()),
      });
      setForm(null);
      toast.show('Band saved', 'success');
      await load();
    } catch (e) { setFormError((e as Error).message); }
    finally { setSaving(false); }
  };

  if (loading) return <LoadingState>Loading bands...</LoadingState>;
  if (!data) return null;

  const field = (key: keyof Omit<BandForm, 'id' | 'setId'>, label: string, testId: string, w = 112) => (
    <TextInput w={w} size="xs" type="text"
      value={form?.[key] ?? ''}
      onChange={(e) => { const v = e.target.value; setForm((f) => (f ? { ...f, [key]: v } : f)); }}
      placeholder={label} aria-label={label} data-testid={testId}
      styles={key === 'name' ? undefined : { input: { textAlign: 'right' } }}
    />
  );

  return (
    <Box className={styles.s6}>
      <Group gap={8} justify="space-between" wrap="nowrap">
        <Text component="p" className={styles.s7} data-testid="dimensions-rule">
          {clientId == null
            ? 'The default bands. An item that none of a client\'s own bands covers is priced on these.'
            : data.usingOwnRows
              ? `${data.clientLabel} has its own bands below. An item one of them covers is priced on that band, and any other item uses the default bands.`
              : `${data.clientLabel} has no bands of its own, so the default bands below apply. A band added here prices the items it covers, and any other item uses the default bands.`}
        </Text>
        <Button variant="primary" size="sm" type="button" disabled={form != null} onClick={() => openForm(null)}>
          Add band
        </Button>
      </Group>

      {form && (
        <Box>
          <Group gap={8}>
            {field('name', 'Name (optional)', 'band-name', 144)}
            {field('fromCubic', 'Cubic from', 'band-from-cubic')}
            {field('toCubic', 'Cubic to', 'band-to-cubic')}
            {field('fromWeight', 'Weight from', 'band-from-weight')}
            {field('toWeight', 'Weight to', 'band-to-weight')}
            {field('rate', 'Cubic rate', 'band-rate')}
            <Button variant="primary" size="sm" type="button" disabled={saving} onClick={save} data-testid="band-save">
              {saving ? 'Saving...' : form.id == null ? 'Add' : 'Save'}
            </Button>
            <Button variant="ghost" size="sm" type="button" disabled={saving} onClick={() => { setForm(null); setFormError(null); }}>
              Cancel
            </Button>
          </Group>
          {formError && (
            <Text component="p" fz="xs" c="red" mt={4} data-testid="band-error">
              {formError}
            </Text>
          )}
        </Box>
      )}

      <Box bdrs="var(--mantine-radius-card)" bd="1px solid var(--dd-outline-variant)" className={styles.s10}>
        <Table className={styles.s11}>
          <Table.Thead className={styles.s12}>
            <Table.Tr className={styles.s13}>
              <Table.Th className={styles.s24}>Name</Table.Th>
              <Table.Th className={styles.s24}>Set</Table.Th>
              <Table.Th className={styles.s25}>Cubic from</Table.Th>
              <Table.Th className={styles.s25}>Cubic to</Table.Th>
              <Table.Th className={styles.s25}>Weight from</Table.Th>
              <Table.Th className={styles.s25}>Weight to</Table.Th>
              <Table.Th className={styles.s25}>Cubic rate</Table.Th>
              <Table.Th className={styles.s26} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {data.rows.length === 0 && (
              <Table.Tr><Table.Td colSpan={8} className={styles.s27}>
                No dimension bands.
              </Table.Td></Table.Tr>
            )}
            {data.rows.map((r) => (
              <Table.Tr key={r.id} className={styles.s16}>
                <Table.Td className={styles.s28}>{r.name ?? '-'}</Table.Td>
                <Table.Td className={styles.s29}>{r.setName ?? '-'}</Table.Td>
                <Table.Td className={styles.s30}>{r.fromCubic ?? '-'}</Table.Td>
                <Table.Td className={styles.s30}>{r.toCubic ?? '-'}</Table.Td>
                <Table.Td className={styles.s30}>{r.fromWeight ?? '-'}</Table.Td>
                <Table.Td className={styles.s30}>{r.toWeight ?? '-'}</Table.Td>
                <Table.Td className={styles.s31}>{r.cubicRate}</Table.Td>
                <Table.Td className={styles.s18}>
                  {/* Edit only on a band this view owns (D5): a client view
                      showing the default bands cannot change them. */}
                  {r.clientId === clientId && (
                    <Button variant="ghost" size="sm" type="button" disabled={form != null} onClick={() => openForm(r)}>
                      Edit
                    </Button>
                  )}
                  {(clientId == null || data.usingOwnRows) && (
                    <Button variant="ghost" size="sm" type="button" disabled={form != null} onClick={() => remove(r.id)}>
                      Delete
                    </Button>
                  )}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Box>
    </Box>
  );
}

// ─── SURCHARGES ────────────────────────────────────────────────────────────

function SurchargesView({ clientId }: { clientId: number | null }) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const [rows, setRows] = useState<Surcharge[]>([]);
  const [loading, setLoading] = useState(false);
  const [newCode, setNewCode] = useState('');
  const [newAmount, setNewAmount] = useState('');
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await pricingService.surcharges(clientId);
      setRows(res.response ?? []);
    } catch (e) { toast.show((e as Error).message, 'error'); setRows([]); }
    finally { setLoading(false); }
  }, [clientId, toast]);
  useEffect(() => { void load(); }, [load]);

  const add = async () => {
    const parsed = parseMoney(newAmount);
    if (parsed.error) { toast.show(parsed.error, 'error'); return; }
    setAdding(true);
    try {
      await pricingService.upsertSurcharge({
        postcode: newCode, clientId, surcharge: parsed.value,
      });
      setNewCode(''); setNewAmount('');
      await load();
      toast.show('Surcharge saved', 'success');
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setAdding(false); }
  };

  const remove = async (s: Surcharge) => {
    const ok = await askConfirm({
      title: 'Delete surcharge',
      message: `Remove the surcharge on ${s.code}?`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await pricingService.deleteSurcharge(s.id);
      await load();
      toast.show('Surcharge deleted', 'success');
    } catch (e) { toast.show((e as Error).message, 'error'); }
  };

  return (
    <Box className={styles.s6}>
      <Group gap={8}>
        <TextInput w={112}
          type="text"
          value={newCode}
          onChange={(e) => setNewCode(e.target.value)}
          placeholder="Postcode"
          data-testid="surcharge-code"
        />
        <TextInput w={112} styles={{ input: { textAlign: 'right' } }}
          type="text"
          value={newAmount}
          onChange={(e) => setNewAmount(e.target.value)}
          placeholder="Surcharge"
          data-testid="surcharge-amount"
        />
        <Button variant="primary" size="sm"
          type="button"
          disabled={adding || !newCode.trim()}
          onClick={add}
          data-testid="surcharge-add"
        >
          {adding ? 'Saving...' : 'Add'}
        </Button>
        <Text component="span" className={styles.s7}>
          {loading ? 'Loading...' : `${rows.length} surcharge${rows.length === 1 ? '' : 's'}`}
        </Text>
      </Group>

      <Box bdrs="var(--mantine-radius-card)" bd="1px solid var(--dd-outline-variant)" className={styles.s32}>
        <Table className={styles.s11}>
          <Table.Thead className={styles.s12}>
            <Table.Tr className={styles.s13}>
              <Table.Th className={styles.s24}>Postcode</Table.Th>
              <Table.Th className={styles.s25}>Surcharge</Table.Th>
              <Table.Th className={styles.s26} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.length === 0 && !loading && (
              <Table.Tr><Table.Td colSpan={3} className={styles.s27}>
                No surcharges.
              </Table.Td></Table.Tr>
            )}
            {rows.map((s) => (
              <Table.Tr key={s.id} className={styles.s16}>
                <Table.Td className={styles.s33}>{s.code}</Table.Td>
                <Table.Td className={styles.s30}>{money(s.surcharge)}</Table.Td>
                <Table.Td className={styles.s18}>
                  <Button variant="ghost" size="sm" type="button" onClick={() => remove(s)}>
                    Delete
                  </Button>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Box>
    </Box>
  );
}

// ─── SPEEDS ────────────────────────────────────────────────────────────────

function SpeedsView({ clientId }: { clientId: number | null }) {
  const toast = useToast();
  const [rows, setRows] = useState<OfferedSpeed[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const [q, setQ] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await pricingService.speeds(clientId);
      setRows(res.response ?? []);
    } catch (e) { toast.show((e as Error).message, 'error'); setRows([]); }
    finally { setLoading(false); }
  }, [clientId, toast]);
  useEffect(() => { void load(); }, [load]);

  const toggle = async (s: OfferedSpeed, offered: boolean) => {
    setBusy(s.speedId);
    try {
      const res = await pricingService.setSpeedOffered(s.speedId, offered, clientId);
      setRows((prev) => prev.map((x) => x.speedId === s.speedId ? res.response : x));
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setBusy(null); }
  };

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? rows.filter((r) => r.name.toLowerCase().includes(needle)) : rows;
  }, [rows, q]);

  return (
    <Box className={styles.s6}>
      <Group gap={8} justify="space-between" wrap="nowrap">
        <Text component="p" className={styles.s7}>
          {loading ? 'Loading...' : `${filtered.length} speed${filtered.length === 1 ? '' : 's'}`}
          {clientId != null && ' - ticked means offered on this client\'s scheduled jobs.'}
        </Text>
        <TextInput w={192}
          type="text"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search speeds..."
        />
      </Group>

      <Box bdrs="var(--mantine-radius-card)" bd="1px solid var(--dd-outline-variant)" className={styles.s34}>
        <Table className={styles.s11}>
          <Table.Thead className={styles.s35}>
            <Table.Tr className={styles.s13}>
              <Table.Th className={styles.s36}>Offered</Table.Th>
              <Table.Th className={styles.s24}>Speed</Table.Th>
              {clientId != null && <Table.Th className={styles.s24}>Globally</Table.Th>}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {filtered.map((s) => (
              <Table.Tr key={s.speedId} className={styles.s16}>
                <Table.Td className={styles.s37}>
                  <Checkbox
                    size="xs"
                    checked={s.offeredForClient}
                    disabled={busy === s.speedId}
                    data-testid={`speed-offered-${s.speedId}`}
                    aria-label={`Offer ${s.name}`}
                    onChange={(e) => toggle(s, e.target.checked)}
                  />
                </Table.Td>
                <Table.Td className={styles.s28}>{s.name}</Table.Td>
                {clientId != null && (
                  <Table.Td className={styles.s29}>
                    {s.offeredGlobally ? 'offered' : '-'}
                  </Table.Td>
                )}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Box>

      {clientId != null && (
        <Text component="p" fs="italic" className={styles.s7}>
          A client with any speeds of its own is offered exactly those, so the global column is
          context rather than a second answer.
        </Text>
      )}
    </Box>
  );
}
