import { useEffect, useMemo, useState } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useAuth } from '../../context/AuthContext';
import { isAuCountry } from '../../lib/tenantLabels';
import { useToast } from '../../context/ToastContext';
import { useConfirm } from '../../context/ConfirmContext';
import { clientsService, type ClientSettingsDto } from '../../services/clientsService';
import { addressService, type RegionDto } from '../../services/addressService';
import { templatesService, type TemplateDto } from '../../services/templatesService';
import { bulkImportService, type BulkReferenceCheckError } from '../../services/bulkImportService';
import { mappedReferenceRows, referenceErrorLines } from './referenceCheck';
import {
  autoMapTruckFields,
  autoMatchColumn,
  columnHasTruckSpeed,
  quantityProblemLine,
  requiredFieldLines,
  requiredFieldProblems,
  truckFieldsEligible,
  truckInPlay,
  remapAfterTemplateClear,
  urgentFieldsFor,
  type UrgentField,
  type WizardAction,
  type WizardState,
} from './wizardState';
import { ActionIcon, Checkbox, NativeSelect, TextInput, Group, Box, SimpleGrid, Text } from '@mantine/core';
import classes from './MapColumnsModal.module.css';
interface Props {
  open: boolean;
  state: WizardState;
  dispatch: (action: WizardAction) => void;
  onBack: () => void;
  onNext: () => void;
  onCancel: () => void;
}

/**
 * MapColumnsModal - Step 2 of the wizard. Three-column layout matching
 * BulkImportHyper's homeView.html step2:
 *   - LEFT   Required system fields (label + Data-Seems-OK badge)
 *   - MIDDLE Customer column dropdown (populated from parsed headers)
 *   - RIGHT  Options panel (overrides, origin, template placeholders)
 *
 * Row preview pagination at the bottom cycles through parsed rows and
 * shows the currently-mapped values inline.
 */
export function MapColumnsModal({ open, state, dispatch, onBack, onNext, onCancel }: Props) {
  const auth = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const isUsTenant = auth.isUsTenant || state.client?.isUsTenant || false;
  const isAuTenant = isAuCountry(auth.countryCode);

  const [settings, setSettings] = useState<ClientSettingsDto | null>(null);
  const [regions, setRegions] = useState<RegionDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [previewIdx, setPreviewIdx] = useState(0);
  // Contact-owned templates. Loaded once when the modal opens; getTemplates
  // is filtered server-side by ContactID so no client-side scoping is needed.
  const [templates, setTemplates] = useState<TemplateDto[]>([]);
  const [referenceErrors, setReferenceErrors] = useState<BulkReferenceCheckError[]>([]);
  const [checkingReferences, setCheckingReferences] = useState(false);

  const truckEligible = truckFieldsEligible(state, isUsTenant);
  const truckActive = truckInPlay(state, isUsTenant);

  const fields = useMemo(
    () => urgentFieldsFor(
      isUsTenant,
      state.importType,
      state.options.autogenerateJobNumber,
      state.options.routeStartsFromClientSite,
      settings
        ? {
            referenceAMandatory: settings.referenceAMandatory,
            referenceAMessage: settings.referenceAMessage,
            referenceBMandatory: settings.referenceBMandatory,
            referenceBMessage: settings.referenceBMessage,
          }
        : undefined,
      !!state.options.overrideDimensions?.trim(),
      truckActive,
      isAuTenant
    ),
    [
      isUsTenant,
      state.importType,
      state.options.autogenerateJobNumber,
      state.options.routeStartsFromClientSite,
      settings,
      state.options.overrideDimensions,
      truckActive,
      isAuTenant,
    ]
  );
  const parsedHeaders = state.parsed?.headers ?? [];
  const parsedRows = state.parsed?.rows ?? [];
  const currentRow = parsedRows[previewIdx] ?? {};

  // First open: auto-map + load client settings + regions in parallel.
  useEffect(() => {
    if (!open) return;
    if (!state.client) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const auto: Record<string, string> = { ...state.mapping };
        for (const f of fields) {
          if (auto[f.key]) continue;
          const match = autoMatchColumn(f, parsedHeaders);
          if (match) auto[f.key] = match;
        }
        if (!cancelled) dispatch({ type: 'SET_MAPPING', mapping: auto });

        const [settingsRes, regionsRes, templatesRes] = await Promise.all([
          clientsService.getSettings(state.client!.id),
          isUsTenant ? addressService.getRegions() : Promise.resolve(null),
          // Templates are contact-owned, not client-owned, so we fetch the
          // full list once. Failure is not fatal - the wizard still works
          // without templates, so we swallow the error and log it.
          templatesService.getTemplates().catch(() => null),
        ]);
        if (cancelled) return;
        setSettings(settingsRes.response.settings);
        // Also push the settings onto wizard state so downstream steps
        // (SchedulePickerModal) can read schedules/speeds without a
        // second /clients/{id}/settings fetch. Mirrors BulkImportHyper's
        // `import.client = { ...clientSettings }` write on client-select.
        dispatch({ type: 'SET_CLIENT_SETTINGS', settings: settingsRes.response.settings });
        if (regionsRes) setRegions(regionsRes.response.regions ?? []);
        if (templatesRes) setTemplates(templatesRes.response.templates ?? []);
      } catch (e) {
        if (!cancelled) toast.show(`Couldn’t load client settings: ${(e as Error).message}`, 'error');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, state.client?.id, isUsTenant, state.importType, state.options.autogenerateJobNumber]);

  // The errors above were for the columns mapped then.
  useEffect(() => {
    setReferenceErrors([]);
  }, [state.mapping.clientRefA, state.mapping.clientRefB]);

  // Spot a Speed column that names a truck speed as soon as settings arrive,
  // so the truck fields appear without the operator asking. A Speed column with
  // only P2P values stays unmapped and the step looks as it always has.
  useEffect(() => {
    if (!open || !truckEligible || state.mapping.speed) return;
    const speedField: UrgentField = { key: 'speed', label: 'Speed', aliases: ['Service', 'Service Level', 'Speed Code'], showFor: 'nz' };
    const column = autoMatchColumn(speedField, parsedHeaders);
    if (column && columnHasTruckSpeed(state, column)) {
      dispatch({ type: 'PATCH_MAPPING', field: 'speed', column });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, truckEligible]);

  useEffect(() => {
    if (!open || !truckActive) return;
    dispatch({ type: 'SET_MAPPING', mapping: autoMapTruckFields(fields, parsedHeaders, state.mapping) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, truckActive]);

  // Visible fields = all urgentFields minus those hidden by option toggles:
  //   - OverrideFromContact hides fromContact (the override supplies it).
  // RouteStartsFromClientSite does NOT hide anything here: per Steve's
  // brief (KEVIN-USA-BULK-UPLOADER-BRIEF-2026-06-23 item 5) and legacy
  // homeControl.js:1198-1213, ticking it is what SHOWS the from* columns,
  // because the uploaded From fields become the routed origin.
  // urgentFieldsFor already adds them only when the box is ticked.
  const overrideContactSet = !!state.options.overrideFromContact?.trim();
  const visibleFields = fields.filter((f) => {
    if (overrideContactSet && f.key === 'fromContact') return false;
    return true;
  });

  // A required field counts as "missing" when either:
  //   - no column is mapped, OR
  //   - the mapped column is blank in at least one parsed row.
  // The second rule catches the case where the operator picked a column
  // that exists in the sheet but has no values (e.g. an empty Job Number
  // column). Without this the wizard advances to the import step and the
  // server bounces the batch with a validation 400. Note that when
  // Autogenerate Job Number is ticked, jobNumber is not present in
  // visibleFields at all (see urgentFieldsFor in wizardState.ts:394-402),
  // so ticking Autogen automatically satisfies this check.
  const requiredProblems = requiredFieldProblems(visibleFields, state.mapping, parsedRows);
  const missingRequired = [...requiredProblems.unmapped, ...requiredProblems.blank.map((b) => b.label)];
  const requiredLines = requiredFieldLines(requiredProblems);
  // #319. Quantity is optional, but a cell that is filled must be a whole
  // number from 1 to 32767. Blocks Next like a blank required field does.
  const quantityLine = quantityProblemLine(state.mapping, parsedRows);
  const blockingLines = quantityLine ? [...requiredLines, quantityLine] : requiredLines;

  // A row the server would refuse, shown on the step that can still fix it. The
  // on-demand import checks again per row. Routed imports do not run this check.
  async function checkReferences(): Promise<boolean> {
    setCheckingReferences(true);
    setReferenceErrors([]);
    try {
      const { response } = await bulkImportService.checkReferences(
        mappedReferenceRows(parsedRows, state.mapping, state.client!.id)
      );
      const errors = response.errors ?? [];
      setReferenceErrors(errors);
      return errors.length === 0;
    } catch {
      toast.show('Couldn’t check client references. They will be checked again when the file imports.', 'warning');
      return true;
    } finally {
      setCheckingReferences(false);
    }
  }

  async function handleNext() {
    if (missingRequired.length > 0) {
      const jobNumberBlocked = missingRequired.includes('Job Number');
      // From Contact has a second, non-obvious way to satisfy it, so name it
      // rather than telling the operator to map a column this sheet may not
      // have. Same wording as the server's own rejection.
      const fromContactBlocked = missingRequired.includes('From Contact');
      const msg = jobNumberBlocked
        ? `Job Number is empty in one or more rows. Map a column with values or tick 'Autogenerate Job Number'.`
        : fromContactBlocked && missingRequired.length === 1
          ? `From Contact is required. Map a column, or pick someone under 'Override From Contact' to use for every row.`
          : requiredLines.join(' ');
      toast.show(msg, 'warning');
      return;
    }
    if (quantityLine) {
      toast.show(quantityLine, 'warning');
      return;
    }
    if (state.importType === 'onDemand' && state.client && !(await checkReferences())) return;
    onNext();
  }

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title="Map the Columns"
      size="5xl"
      loading={loading}
      loadingMessage="Loading client settings, regions, and templates..."
      footer={
        <Group gap={0} justify="space-between" wrap="nowrap">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Group gap={8} align="stretch" wrap="nowrap">
            <Button variant="neutral" onClick={onBack}>
              Back
            </Button>
            <Button
              variant="primary"
              onClick={handleNext}
              disabled={missingRequired.length > 0 || quantityLine != null || checkingReferences}
            >
              {checkingReferences ? 'Checking...' : 'Next'}
            </Button>
          </Group>
        </Group>
      }
    >
      <Box className={classes.box1}>
        <Box display="grid" className={classes.box2}>
          <div>
            <SimpleGrid cols={2} spacing={8} mb={8} fz="xs" fw={600} className={classes.simplegrid1}>
              <div>Required Columns</div>
              <div>Customer Columns</div>
            </SimpleGrid>
            <Box className={classes.box3}>
              {visibleFields.map((f) => {
                const mapped = state.mapping[f.key] || '';
                const value = mapped ? currentRow[mapped] : '';
                const hasValue = mapped && value != null && value !== '';
                return (
                  <SimpleGrid key={f.key} cols={2} spacing={8} className={classes.simplegrid2}>
                    <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" px={8} py={6} className={classes.box4}>
                      <Group gap={4} wrap="nowrap" fz="xs" fw={500} className={classes.simplegrid1}>
                        <Text component="span" className={classes.text1}>&gt;</Text>
                        {f.label}
                        {f.required && <Text component="span" c="red" className={classes.text2}>*</Text>}
                      </Group>
                      <Box mt={2} className={classes.text2}>
                        {!mapped ? (
                          <Text component="span" className={classes.text3}>Select a field</Text>
                        ) : hasValue ? (
                          <Text component="span" c="green">Data Seems OK</Text>
                        ) : f.required ? (
                          <Text component="span" c="red" fw={600}>Invalid</Text>
                        ) : (
                          <Text component="span" c="orange">Field selected but empty</Text>
                        )}
                      </Box>
                    </Box>
                    <div
                      className={`${classes.div1} ${ mapped ? classes.div2 : classes.div3 }`}
                    >
                      <NativeSelect value={mapped} onChange={(e) =>
                          dispatch({ type: 'PATCH_MAPPING', field: f.key, column: e.target.value })
                        } aria-label={`Map ${f.label}`} size="xs" w="100%">
                        <option value="">
                          Choose Field... {f.required ? '' : '( Optional )'}
                        </option>
                        {parsedHeaders.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </NativeSelect>
                      <Box mt={2} className={classes.box5}>
                        {mapped ? String(value) : ' '}
                      </Box>
                    </div>
                  </SimpleGrid>
                );
              })}
            </Box>
            <Group gap={8} justify="center" wrap="nowrap" mt="sm" fz="xs" className={classes.simplegrid1}>
              <ActionIcon
                variant="subtle"
                size="sm"
                aria-label="Jump back 10 rows"
                onClick={() => setPreviewIdx((i) => Math.max(0, i - 10))}
              >
                &lt;&lt;
              </ActionIcon>
              <ActionIcon
                variant="subtle"
                size="sm"
                aria-label="Previous row"
                onClick={() => setPreviewIdx((i) => Math.max(0, i - 1))}
              >
                &lt;
              </ActionIcon>
              <span>
                Row {parsedRows.length === 0 ? 0 : previewIdx + 1} of {parsedRows.length}
              </span>
              <ActionIcon
                variant="subtle"
                size="sm"
                aria-label="Next row"
                onClick={() => setPreviewIdx((i) => Math.min(parsedRows.length - 1, i + 1))}
              >
                &gt;
              </ActionIcon>
              <ActionIcon
                variant="subtle"
                size="sm"
                aria-label="Jump forward 10 rows"
                onClick={() => setPreviewIdx((i) => Math.min(parsedRows.length - 1, i + 10))}
              >
                &gt;&gt;
              </ActionIcon>
            </Group>
          </div>

          <Box bdrs="sm" p="sm" className={classes.box6}>
            {/*
              Override From Contact - the value is the display name
              ("FirstName Surname") which NewImportWizard.buildJobs stamps
              onto every row's fromContact. Mirrors homeControl.js:2317-2318
              in BulkImportHyper (formatString(`${first} ${surname}`)). We
              use the composite name as the option value rather than an ID
              because ContactDto on the server does not carry an ID field,
              and the override is applied purely on the frontend before
              submit.
            */}
            <NativeSelect value={state.options.overrideFromContact} onChange={(e) =>
                dispatch({
                  type: 'SET_OPTIONS',
                  options: { overrideFromContact: e.target.value },
                })
              } disabled={loading || !settings} size="xs" w="100%">
              <option value="">Override From Contact... (Optional)</option>
              {settings?.contacts?.map((c, i) => {
                const name = `${c.firstName ?? ''} ${c.surname ?? ''}`.trim();
                return (
                  <option key={`${name}-${i}`} value={name}>
                    {name}
                  </option>
                );
              })}
            </NativeSelect>

            {/*
              Override Dimensions - encodes the picked stock size as
              "name|length|width|height|weight" so buildJobs can decode and
              stamp per-row length/width/height/weight without needing a
              second settings lookup. Mirrors homeControl.js:2320-2325 in
              BulkImportHyper (job.length = stockSize.length; etc).
            */}
            <NativeSelect value={state.options.overrideDimensions} onChange={(e) =>
                dispatch({
                  type: 'SET_OPTIONS',
                  options: { overrideDimensions: e.target.value },
                })
              } disabled={loading || !settings} size="xs" w="100%">
              <option value="">Override Dimensions... (Optional)</option>
              {settings?.stockSizes?.map((s, i) => {
                const encoded = [
                  s.name ?? '',
                  s.length ?? 0,
                  s.width ?? 0,
                  s.height ?? 0,
                  s.weight ?? 0,
                ].join('|');
                return (
                  <option key={`${s.name}-${i}`} value={encoded}>
                    {s.name}
                  </option>
                );
              })}
            </NativeSelect>

            {truckEligible && (
              <label className={classes.label1}>
                <Checkbox data-testid="truck-jobs-toggle" checked={truckActive} disabled={truckActive && !state.options.truckJobs} onChange={(e) =>
                    dispatch({ type: 'SET_OPTIONS', options: { truckJobs: e.target.checked } })
                  } size="xs" />
                This file has truck jobs
              </label>
            )}

            {isUsTenant && (
              <NativeSelect value={state.options.stopType} onChange={(e) =>
                  dispatch({ type: 'SET_OPTIONS', options: { stopType: e.target.value } })
                } size="xs" w="100%">
                <option value="mapped">Stop Type - use mapped column</option>
                <option value="pickup">Stop Type - all rows are Pickup</option>
                <option value="dropoff">Stop Type - all rows are Dropoff</option>
              </NativeSelect>
            )}

            {isUsTenant && state.importType === 'routed' && (
              <>
                <label className={classes.label1}>
                  <Checkbox checked={state.options.routeStartsFromClientSite} onChange={(e) =>
                      dispatch({
                        type: 'SET_OPTIONS',
                        options: { routeStartsFromClientSite: e.target.checked },
                      })
                    } size="xs" />
                  Route starts from client site
                </label>
                {!state.options.routeStartsFromClientSite && (
                  <NativeSelect value={state.options.originLocation ?? ''} onChange={(e) =>
                      dispatch({
                        type: 'SET_OPTIONS',
                        options: {
                          originLocation: e.target.value ? Number(e.target.value) : null,
                        },
                      })
                    } size="xs" w="100%">
                    <option value="">Origin Location... (Optional)</option>
                    {regions.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </>
            )}

            {/*
              Select Template - applies a saved column-mapping template
              wholesale. Mirrors BulkImportHyper homeControl.js:applyTemplate
              which sets each urgent field's mapping from the template's
              mapping list. Only fields present in the template are set;
              anything else stays whatever the auto-map produced. templateId
              is stamped onto options so the "Save as template" section
              hides for the currently-loaded template.
            */}
            <Group gap={4} wrap="nowrap">
              <NativeSelect value={state.options.templateId ?? ''} onChange={(e) => {
                  const raw = e.target.value;
                  // Empty selection clears the currently-applied template
                  // (matches legacy homeControl.js:475-486 loadFromTemplate
                  // guard which no-ops when no template is picked, PLUS the
                  // explicit reset when the user re-picks the placeholder).
                  // We rebuild the mapping from auto-map so the operator
                  // sees a clean slate instead of leftover template columns.
                  if (!raw) {
                    const auto = remapAfterTemplateClear(state, isUsTenant, (truck) => urgentFieldsFor(
                      isUsTenant,
                      state.importType,
                      state.options.autogenerateJobNumber,
                      state.options.routeStartsFromClientSite,
                      settings ?? undefined,
                      !!state.options.overrideDimensions?.trim(),
                      truck,
                      isAuTenant
                    ));
                    dispatch({ type: 'APPLY_TEMPLATE', templateId: null, mapping: auto });
                    toast.show('Template cleared.', 'info');
                    return;
                  }
                  const id = Number(raw);
                  const tpl = templates.find((t) => t.id === id);
                  if (!tpl) return;
                  const mapping: Record<string, string> = {};
                  for (const m of tpl.mappings) {
                    // Only carry over template mappings whose customer column
                    // actually exists in this file - a stale mapping to a
                    // renamed column would otherwise silently break auto-map.
                    if (parsedHeaders.includes(m.importField)) {
                      mapping[m.urgentField] = m.importField;
                    }
                  }
                  dispatch({ type: 'APPLY_TEMPLATE', templateId: id, mapping });
                  toast.show(`Applied template "${tpl.name}".`, 'success');
                }} disabled={loading} aria-label="Select a saved column-mapping template" size="xs" flex={1}>
                <option value="">Select Template... (Optional)</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </NativeSelect>
              {/*
                Delete Template - trash button mirrors BulkImportHyper
                homeView.html:318 `<i class="fa-trash" ng-if="import.template"
                ng-click="deleteTemplate()">`. Only shown when a template is
                currently loaded (templateId != null). On success, removes
                the template from the local list + clears templateId, matching
                homeControl.js:322-337.
              */}
              {state.options.templateId != null && (
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  aria-label="Delete this template"
                  title="Delete this template"
                  disabled={loading}
                  onClick={async () => {
                    const id = state.options.templateId;
                    if (id == null) return;
                    const tpl = templates.find((t) => t.id === id);
                    const name = tpl?.name ?? 'this template';
                    const proceed = await confirm({
                      title: 'Delete template',
                      message: `Delete template "${name}"?`,
                      confirmLabel: 'Delete',
                      danger: true,
                    });
                    if (!proceed) return;
                    try {
                      await templatesService.deleteTemplate(id);
                      setTemplates((prev) => prev.filter((t) => t.id !== id));
                      // Clear the selection - mapping stays as-is, matching
                      // legacy which does not undo already-applied mappings.
                      dispatch({ type: 'APPLY_TEMPLATE', templateId: null, mapping: state.mapping });
                      toast.show(`Deleted template "${name}".`, 'success');
                    } catch (e) {
                      toast.show(`Couldn’t delete template: ${(e as Error).message}`, 'error');
                    }
                  }}
                >
                  Delete
                </Button>
              )}
            </Group>

            {/*
              Autogenerate Job Number - when ticked, buildJobs stamps
              every row's jobNumber as "AUTOGENERATE" and the server
              (BulkImportJobFactory.AssignJobNumbersAsync) allocates a
              client-prefixed sequence in one atomic call. urgentFieldsFor
              already drops the Job Number required badge when this flag
              is on (see wizardState.ts:165-173).
            */}
            <label className={classes.label1}>
              <Checkbox checked={state.options.autogenerateJobNumber} onChange={(e) =>
                  dispatch({
                    type: 'SET_OPTIONS',
                    options: { autogenerateJobNumber: e.target.checked },
                  })
                } size="xs" />
              Autogenerate Job Number
            </label>
            {/*
              Import as Completed Jobs - when ticked, the server stamps
              JobStatus = 6, Done = true, ComplTime = now and populates
              PodName with the logged-in contact's name+email. Backend
              already reads request.ImportAsCompleted end-to-end (see
              BulkImportJobFactory.cs:142-149,951-952).
            */}
            <label className={classes.label1}>
              <Checkbox checked={state.options.importAsCompleted} onChange={(e) =>
                  dispatch({
                    type: 'SET_OPTIONS',
                    options: { importAsCompleted: e.target.checked },
                  })
                } size="xs" />
              Import as Completed Jobs
            </label>
            {/*
              Save as template - stamps a saveAsTemplate flag + templateName
              on the wizard state so NewImportWizard.fireImport POSTs to
              /api/templates alongside the import call. Hidden when the
              operator just applied a template (there's nothing to save
              that differs from what's already stored). Mirrors
              BulkImportHyper homeView.html:saveAsTemplate checkbox.
            */}
            {state.options.templateId == null && (
              <Box className={classes.box7}>
                <label className={classes.label1}>
                  <Checkbox checked={state.options.saveAsTemplate} onChange={(e) =>
                      dispatch({
                        type: 'SET_OPTIONS',
                        options: { saveAsTemplate: e.target.checked },
                      })
                    } size="xs" />
                  Save as template
                </label>
                {state.options.saveAsTemplate && (
                  <TextInput type="text" value={state.options.templateName} onChange={(e) =>
                      dispatch({
                        type: 'SET_OPTIONS',
                        options: { templateName: e.target.value },
                      })
                    } placeholder="Template name" aria-label="Template name" maxLength={100} size="xs" w="100%" />
                )}
              </Box>
            )}
          </Box>
        </Box>

        {loading && (
          <Text component="p" mt="sm" ta="center" className={classes.text4}>
            Loading client settings...
          </Text>
        )}
        {blockingLines.length > 0 && (
          <Box mt="sm" p={8} bg="var(--mantine-color-red-light)" bd="1px solid var(--dd-outline-variant)" bdrs="sm" fz="xs" c="red" className={classes.box8}>
            {blockingLines.map((line) => (
              <div key={line}>{line}</div>
            ))}
          </Box>
        )}
        {referenceErrors.length > 0 && (
          <Box
            data-testid="map-reference-errors"
            mt="sm" p={8} bg="var(--mantine-color-red-light)" bd="1px solid var(--dd-outline-variant)" bdrs="sm" fz="xs" c="red" className={classes.box9}
          >
            <Box fw={500}>This client would refuse these records. Fix the file and upload it again, or map a different column.</Box>
            {referenceErrorLines(referenceErrors).map((line) => (
              <div key={line}>{line}</div>
            ))}
          </Box>
        )}
      </Box>
    </Modal>
  );
}
