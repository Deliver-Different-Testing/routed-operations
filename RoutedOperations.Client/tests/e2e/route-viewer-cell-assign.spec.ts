import { test, expect, type Page } from '@playwright/test';
import { RUN_DATE, job, json, mockWillCall, postsTo, routeRun, seedFilters } from './fixtures/willCallMocks';

// Click-to-assign on the Route Viewer (George 2026-12-16: an operator
// clicked the empty Courier "-" cell on the Run List, nothing happened, and
// they thought assigning was broken).
//
// Before the fix (RvRunList.tsx / RvJobDetail.tsx at HEAD): the Courier and
// Agent cells were plain text, so the only way in was the right-click menu.
//
// Rule now (FIX4, Steve + George 2026-12-17): a click on the Courier cell
// assigns a COURIER inline, like despatchweb CourierCell - Assign chip,
// type, pick, done, no dialog. It assigns the same jobs as the right-click
// Assign Route; a row the menu would Re-assign goes through preassign-run
// like the menu. Agents and Network Partners are assigned only from the
// right-click dialog, so the Agent cell stays plain text. The Job Detail
// Courier name assigns that one job and refreshes the Run List after.

const UNASSIGNED = routeRun(-15, 'Burbank to Lab');
const NP_RUN = routeRun(-14, 'Lab to Burbank', { agentName: 'Coastal Medical Couriers', isNpAgent: true, courierName: 'Kim Lee', courierCode: 'KL1' });
const PRE_ASSIGNED = routeRun(-13, 'Glendale Loop', { preAssigned: 1, courierName: 'Pat Pre', courierCode: 'PP1' });

const BURBANK_JOBS = [
  job(20857, 'E896WILLDEL', -15, 'Burbank to Lab', { courierName: 'Jo Detail', courierCode: 'JD1' }),
  job(20866, 'E897WILLDEL', -15, 'Burbank to Lab'),
];
const LAB_JOBS = [job(30001, 'E901WILLDEL', -14, 'Lab to Burbank')];
const GLENDALE_JOBS = [job(40001, 'E950WILLDEL', -13, 'Glendale Loop')];

interface Recorder { runsFetches: number }

async function setup(page: Page, burbankJobs = BURBANK_JOBS) {
  // Catch-all FIRST so any endpoint this spec forgot fails loudly instead of
  // hitting the dev proxy; the specific stubs below win (last registered).
  await page.route('**/api/**', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  await seedFilters(page, {});
  const rec = await mockWillCall(page, {
    runs: [UNASSIGNED, NP_RUN, PRE_ASSIGNED],
    jobsByRun: { [-15]: burbankJobs, [-14]: LAB_JOBS, [-13]: GLENDALE_JOBS },
  });
  const counts: Recorder = { runsFetches: 0 };
  page.on('request', (req) => {
    if (req.method() === 'GET' && new URL(req.url()).pathname === '/api/runviewer/runs') counts.runsFetches += 1;
  });
  await page.route(/\/api\/runviewer\/couriers\/search(\?.*)?$/, (route) =>
    json(route, { response: [{ courierId: 31, name: 'Dana Driver', code: 'DD1', fleet: null, activeJobs: 0 }] }));
  await page.route(/\/api\/runviewer\/jobs\/-?\d+\/assignable-targets\/agents(\?.*)?$/, (route) =>
    json(route, { response: [{ id: 77, name: 'Northshore Agents', hint: null }] }));
  await page.route(/\/api\/runviewer\/jobs\/assign$/, (route) => {
    const body = route.request().postDataJSON() as { jobIds: number[]; targetType: string; targetId: number };
    return json(route, {
      response: {
        succeeded: body.jobIds.length, failed: 0, errors: [], targetType: body.targetType, targetId: body.targetId,
        displayName: body.targetType === 'Courier' ? 'Dana Driver' : 'Northshore Agents',
        moved: 0, fromCourierCodes: [], targetCode: body.targetType === 'Courier' ? 'DD1' : null, failedJobs: [], rejected: [],
      },
    });
  });
  await page.route(/\/api\/runviewer\/jobs\/preassign-run$/, (route) => json(route, { response: 'ok' }));
  return { rec, counts };
}

const runCell = (page: Page, name: string) => page.getByRole('cell', { name, exact: true }).first();
const runRow = (page: Page, name: string) => page.getByRole('row').filter({ has: runCell(page, name) }).first();
const assignDialog = (page: Page) => page.getByRole('dialog', { name: 'Assign route' });
const searchBox = (page: Page) => page.getByRole('textbox', { name: 'Search courier' });

/** Inline picker: type, pick Dana, and the cell goes back to normal. */
async function pickDanaInline(page: Page) {
  await expect(searchBox(page)).toBeFocused();
  await expect(searchBox(page)).toHaveAttribute('placeholder', 'Search couriers...');
  await searchBox(page).fill('dana');
  await page.getByRole('option', { name: 'Dana Driver (DD1)', exact: true }).click();
  await expect(searchBox(page)).toHaveCount(0);
}

/** Right-click Assign Route dialog, Courier tab. */
async function assignToDanaInDialog(page: Page) {
  const dialog = assignDialog(page);
  await expect(dialog).toBeVisible();
  await dialog.getByPlaceholder('Search couriers...').fill('dana');
  await dialog.getByRole('button', { name: /Dana Driver/ }).click();
  await dialog.getByRole('button', { name: 'Assign', exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

test.describe('Route Viewer Courier cell assigns a courier inline', () => {
  test('Assign chip, type, pick: sends the same body as right-click Assign Route', async ({ page }) => {
    const { rec } = await setup(page);
    await page.goto(`/route-viewer?runDate=${RUN_DATE}`);

    const row = runRow(page, 'Burbank to Lab');
    const chip = row.getByRole('button', { name: 'Assign courier', exact: true });
    await expect(chip).toBeVisible();
    await expect(chip).toHaveText(/Assign/);

    await chip.click();
    await expect(assignDialog(page)).toHaveCount(0); // inline, no dialog
    await pickDanaInline(page);
    // Same toast text as the dialog gives for the same assign.
    await expect(page.getByText('Assigned Dana Driver (DD1) as courier to run #-15 (2 jobs).').first()).toBeVisible();

    // Right-click Assign Route on the same row: same body.
    await runCell(page, 'Burbank to Lab').click({ button: 'right' });
    await page.getByRole('button', { name: 'Assign Route', exact: true }).click();
    await assignToDanaInDialog(page);

    await expect.poll(() => postsTo(rec, '/api/runviewer/jobs/assign').length).toBe(2);
    const [fromCell, fromMenu] = postsTo(rec, '/api/runviewer/jobs/assign');
    expect(fromCell).toEqual({ jobIds: [20857, 20866], targetType: 'Courier', targetId: 31 });
    expect(fromCell).toEqual(fromMenu);
  });

  test('the cell click does not run the row click: a two-run selection survives', async ({ page }) => {
    const { rec } = await setup(page);
    await page.goto(`/route-viewer?runDate=${RUN_DATE}`);

    await runCell(page, 'Burbank to Lab').click();
    await runCell(page, 'Lab to Burbank').click({ modifiers: ['Control'] });
    await expect(page.getByText('Pick a run to see its jobs.')).toBeVisible();

    // A plain row click here would collapse the selection to this one row.
    await runRow(page, 'Burbank to Lab').getByRole('button', { name: 'Assign courier', exact: true }).click();
    await expect(page.getByText('Pick a run to see its jobs.')).toBeVisible();
    await pickDanaInline(page);
    await expect(page.getByText('Pick a run to see its jobs.')).toBeVisible();

    // Both selected runs, exactly like the run menu's "Assign 2 runs".
    await expect.poll(() => postsTo(rec, '/api/runviewer/jobs/assign').length).toBe(1);
    expect(postsTo(rec, '/api/runviewer/jobs/assign')[0].jobIds).toEqual([20857, 20866, 30001]);
  });

  test('Escape closes the picker without a request', async ({ page }) => {
    const { rec } = await setup(page);
    await page.goto(`/route-viewer?runDate=${RUN_DATE}`);

    const chip = runRow(page, 'Burbank to Lab').getByRole('button', { name: 'Assign courier', exact: true });
    await chip.click();
    await searchBox(page).fill('dana');
    await page.keyboard.press('Escape');
    await expect(searchBox(page)).toHaveCount(0);
    await expect(chip).toBeFocused();
    expect(postsTo(rec, '/api/runviewer/jobs/assign')).toHaveLength(0);
  });

  test('a pre-assigned row calls preassign-run with the from and to codes', async ({ page }) => {
    const { rec } = await setup(page);
    await page.goto(`/route-viewer?runDate=${RUN_DATE}`);

    await page.getByRole('button', { name: 'Assign courier: Pat Pre:PP1', exact: true }).first().click();
    await pickDanaInline(page);

    await expect.poll(() => postsTo(rec, '/api/runviewer/jobs/preassign-run').length).toBe(1);
    expect(postsTo(rec, '/api/runviewer/jobs/preassign-run')[0])
      .toMatchObject({ runId: -13, toCourierCode: 'DD1', fromCourierCode: 'PP1' });
    expect(postsTo(rec, '/api/runviewer/jobs/assign')).toHaveLength(0);
  });

  test('the Agent cell has no button and a click on it opens nothing', async ({ page }) => {
    const { rec } = await setup(page);
    await page.goto(`/route-viewer?runDate=${RUN_DATE}`);

    const row = runRow(page, 'Lab to Burbank');
    // The cell reads "Coastal Medical Couriers" plus the NP badge.
    const agent = row.getByRole('cell', { name: /^Coastal Medical Couriers/ });
    await expect(agent).toBeVisible();
    await expect(page.getByRole('button', { name: /^Assign agent/ })).toHaveCount(0);
    await expect(agent.getByRole('button')).toHaveCount(0);

    const postsBefore = rec.posts.length;
    await agent.click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(searchBox(page)).toHaveCount(0);
    expect(rec.posts.slice(postsBefore)).toEqual([]);
  });

  test('right-click Assign Route still opens on the Courier tab and can assign an Agent', async ({ page }) => {
    const { rec } = await setup(page);
    await page.goto(`/route-viewer?runDate=${RUN_DATE}`);

    await runCell(page, 'Burbank to Lab').click({ button: 'right' });
    await page.getByRole('button', { name: 'Assign Route', exact: true }).click();
    const dialog = assignDialog(page);
    await expect(dialog.getByRole('radio', { name: /^courier$/i })).toBeChecked();

    await dialog.getByRole('radio', { name: /^agent$/i }).check();
    await dialog.getByPlaceholder('Search agents...').fill('north');
    await dialog.getByRole('button', { name: /Northshore Agents/ }).click();
    await dialog.getByRole('button', { name: 'Assign', exact: true }).click();
    await expect(dialog).toHaveCount(0);

    await expect.poll(() => postsTo(rec, '/api/runviewer/jobs/assign').length).toBe(1);
    expect(postsTo(rec, '/api/runviewer/jobs/assign')[0])
      .toEqual({ jobIds: [20857, 20866], targetType: 'Agent', targetId: 77 });
  });

  test('Job Detail Courier name pick assigns that one job and refreshes the Run List', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1400 });
    // RunViewer's useAutoPoll(..., 25) also refetches /runs every 25 s, which
    // could satisfy the refresh check below on its own. Drop exactly that
    // 25 s interval so only the onAssigned wiring can move the counter.
    // page.clock.install() is not enough: its time keeps flowing at real
    // speed, and pausing it would also freeze the picker's own timers.
    await page.addInitScript(() => {
      const realSetInterval = window.setInterval.bind(window);
      window.setInterval = ((handler: TimerHandler, ms?: number, ...args: unknown[]) =>
        (ms === 25_000 ? 0 : realSetInterval(handler, ms, ...args))) as typeof window.setInterval;
    });
    const { rec, counts } = await setup(page);
    await page.goto(`/route-viewer?runDate=${RUN_DATE}`);

    await runCell(page, 'Burbank to Lab').click();
    await page.getByRole('cell', { name: 'E896WILLDEL', exact: true }).click();

    await page.getByRole('button', { name: 'Assign courier: Jo Detail', exact: true }).click();
    const before = counts.runsFetches;
    await pickDanaInline(page);

    await expect.poll(() => postsTo(rec, '/api/runviewer/jobs/assign').length).toBe(1);
    expect(postsTo(rec, '/api/runviewer/jobs/assign')[0])
      .toEqual({ jobIds: [20857], targetType: 'Courier', targetId: 31 });
    // The run row shows the run's driver, so it must be fetched again.
    await expect.poll(() => counts.runsFetches).toBeGreaterThan(before);
  });
});

// Job Detail Agent / Courier cards are narrow in the default layout (four
// cards side by side under the map). Found in the local browser test at
// 1600x950: an Assign chip ran past its card's right border and covered the
// neighbouring card's NAME label. The chip, the open picker and an assigned
// name must stay inside the Courier card at that width.
test.describe('Job Detail Courier picker stays inside its card', () => {
  const LONG_NAME = 'Maximiliana Featherstonehaugh-Worthington'; // 41 chars

  /** Box of the InfoCard whose header reads `title`, plus its overflow. */
  async function cardOf(el: ReturnType<Page['locator']>, title: string) {
    return el.evaluate((node, t) => {
      let c: HTMLElement | null = node as HTMLElement;
      while (c && c.firstElementChild?.textContent?.trim().toLowerCase() !== t) c = c.parentElement;
      if (!c) throw new Error(`no card titled ${t}`);
      const r = c.getBoundingClientRect();
      return { left: r.left, right: r.right, scrollWidth: c.scrollWidth, clientWidth: c.clientWidth };
    }, title.toLowerCase());
  }

  async function openDetail(page: Page, jobNumber: string) {
    await page.setViewportSize({ width: 1600, height: 950 });
    await page.goto(`/route-viewer?runDate=${RUN_DATE}`);
    await runCell(page, 'Burbank to Lab').click();
    await page.getByRole('cell', { name: jobNumber, exact: true }).click();
  }

  test('empty Courier: the Assign chip and the open picker stay inside the card', async ({ page }) => {
    await setup(page);
    await openDetail(page, 'E897WILLDEL');

    const chip = page.getByRole('button', { name: 'Assign courier', exact: true }).last();
    await expect(chip).toBeVisible();
    const card = await cardOf(chip, 'Courier');
    const c = (await chip.boundingBox())!;
    expect(c.x).toBeGreaterThanOrEqual(card.left);
    expect(c.x + c.width).toBeLessThanOrEqual(card.right);
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);

    await chip.click();
    const input = searchBox(page);
    await expect(input).toBeVisible();
    const open = await cardOf(input, 'Courier');
    const i = (await input.boundingBox())!;
    expect(i.x).toBeGreaterThanOrEqual(open.left);
    expect(i.x + i.width).toBeLessThanOrEqual(open.right);
    expect(open.scrollWidth).toBeLessThanOrEqual(open.clientWidth);
  });

  test('a long assigned courier name wraps inside its card', async ({ page }) => {
    await setup(page, [job(20857, 'E896WILLDEL', -15, 'Burbank to Lab', { courierName: LONG_NAME, courierCode: 'MF1' })]);
    await openDetail(page, 'E896WILLDEL');

    const link = page.getByRole('button', { name: `Assign courier: ${LONG_NAME}`, exact: true });
    await expect(link).toBeVisible();
    const card = await cardOf(link, 'Courier');
    const b = (await link.boundingBox())!;

    expect(b.height).toBeGreaterThan(40); // wrapped over several lines, not one long line
    expect(b.x).toBeGreaterThanOrEqual(card.left);
    expect(b.x + b.width).toBeLessThanOrEqual(card.right);
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
  });
});

// FIX5, found in the local browser test at 1600x950: the picker dropdown took
// the ~70 px Run List cell width, so "3 / Amish / Kumar" wrapped one word per
// line. The dropdown has its own width now and must stay in the viewport.
test.describe('Inline courier picker dropdown', () => {
  test('in a narrow Run List cell it is wide enough for a name on one line and stays in the viewport', async ({ page }) => {
    await setup(page);
    await page.route(/\/api\/runviewer\/couriers\/search(\?.*)?$/, (route) =>
      json(route, { response: [{ courierId: 3, name: 'Amish Kumar', code: '3', fleet: null, activeJobs: 0 }] }));
    await page.setViewportSize({ width: 1600, height: 950 });
    await page.goto(`/route-viewer?runDate=${RUN_DATE}`);

    await runRow(page, 'Burbank to Lab').getByRole('button', { name: 'Assign courier', exact: true }).click();
    await searchBox(page).fill('amish');
    const option = page.getByRole('option', { name: 'Amish Kumar (3)', exact: true });
    await expect(option).toBeVisible();

    const list = (await page.getByRole('listbox').boundingBox())!;
    const opt = (await option.boundingBox())!;
    expect(list.width).toBeGreaterThanOrEqual(240);
    expect(opt.height).toBeLessThan(40); // one line
    expect(list.x).toBeGreaterThanOrEqual(0);
    expect(list.y).toBeGreaterThanOrEqual(0);
    expect(list.x + list.width).toBeLessThanOrEqual(1600);
    expect(list.y + list.height).toBeLessThanOrEqual(950);
  });

  // FIX6, found in the local browser test at 1600x950: typing "3" returned
  // 153 couriers and the uncapped list was 5176 px tall, ran off the screen
  // and made the page 5802 px tall. The list is capped and scrolls now, and
  // arrowing down keeps the active option in view.
  test('a long result list is capped, scrolls, and keeps the active option in view', async ({ page }) => {
    await setup(page);
    const many = Array.from({ length: 150 }, (_, i) => ({
      courierId: 1000 + i, name: `Courier ${i}`, code: `3${i}`, fleet: null, activeJobs: 0,
    }));
    await page.route(/\/api\/runviewer\/couriers\/search(\?.*)?$/, (route) => json(route, { response: many }));
    await page.setViewportSize({ width: 1600, height: 950 });
    await page.goto(`/route-viewer?runDate=${RUN_DATE}`);

    await runRow(page, 'Burbank to Lab').getByRole('button', { name: 'Assign courier', exact: true }).click();
    await searchBox(page).fill('3');
    const listbox = page.getByRole('listbox');
    await expect(listbox.getByRole('option')).toHaveCount(150);

    const box = (await listbox.boundingBox())!;
    expect(box.height).toBeLessThanOrEqual(300);
    expect(box.y + box.height).toBeLessThanOrEqual(950);
    const sizes = await listbox.evaluate((el) => ({
      scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
      docHeight: document.documentElement.scrollHeight, viewport: window.innerHeight,
    }));
    expect(sizes.docHeight).toBeLessThanOrEqual(sizes.viewport + 1);
    expect(sizes.scrollHeight).toBeGreaterThan(sizes.clientHeight);

    for (let i = 0; i < 20; i += 1) await page.keyboard.press('ArrowDown');
    const active = listbox.locator('[data-combobox-selected]');
    await expect(active).toHaveCount(1);
    await expect(active).toHaveText('Courier 20 (320)');
    const inView = await active.evaluate((opt) => {
      const o = opt.getBoundingClientRect();
      const c = opt.closest('[role="listbox"]')!.getBoundingClientRect();
      return o.top >= c.top - 1 && o.bottom <= c.bottom + 1;
    });
    expect(inView).toBe(true);
  });
});
