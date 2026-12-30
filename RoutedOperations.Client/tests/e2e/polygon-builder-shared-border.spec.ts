import { test, expect, type Page, type Route } from '@playwright/test';
import { applyUserOverride, mockEverything } from './fixtures/npSession';

// Polygon Builder, shared-border spec 3.1 / 3.3 (Marcus, 9 Dec 2026), end to
// end in a real browser with every /api call mocked.
//
// (a) A long corridor name used to be cut off on one line ("Tirua to Putaruru
//     C..."), so shapes were hard to find. The list name now wraps to two
//     lines of 14px / 600 before clamping, and the tooltip starts with the
//     full name. jsdom cannot lay text out, so only a browser can check this.
// (b) "Add to zone" refused by the server (shared area over the limits) shows
//     the server's message verbatim under the zone picker.
// (c) A shape that only touches its neighbour is accepted: the picker closes
//     and the new zone membership is listed.
//
// The page shows only an error without a Google Maps key, so a fake key is
// set and the SDK request is blocked: window.google never appears, the map is
// never built (PolygonBuilder waits for it), and the sidebar renders.

const LONG_NAME =
  'Tirua to Putaruru Corridor via Lichfield, Tokoroa, Kinleith Mill and the Old Taupo Road back to Tirau';

const REFUSAL =
  '"Tirua to Putaruru Corridor" overlaps "Cambridge to Tirau Corridor" (Zone 5 of Std Regional) '
  + 'by about 9.8 ha. Shapes in different zones can touch but not overlap. '
  + 'Reshape one of them, or put both in the same zone.';

const polygon = (over: Record<string, unknown> = {}) => ({
  polygonId: 1, name: LONG_NAME, apps: ['SCHEDULES'], layer: null, sourceType: 0, sourceCode: null,
  points: [], zoneNameId: null, postcodeGroupId: null, zoneMemberships: [], attachedScheduleNames: [],
  attachedRoutes: [], attachedRouteCount: 0, ...over,
});

const ZONES = [{
  countryCode: 'NZ', depotId: 4, depotName: 'Hamilton', postcodeCount: 0,
  groups: [{
    groupId: 11, groupName: 'Std Regional', zoneName: null, postcodeCount: 0,
    zones: [{ zone: 5, postcodes: [] }, { zone: 6, postcodes: [] }],
  }],
}];

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

/** Mocks the list, the zone picker and POST /zones. Returns the bodies posted. */
async function mockPolygonBuilder(page: Page, addToZone: { status: number; body: unknown }) {
  const posted: unknown[] = [];
  let placed = false;
  await applyUserOverride(page, { googleMapsKey: 'e2e-fake-key' });
  await page.route(/maps\.googleapis\.com/, (r) => r.abort());
  // Playwright matches routes in REVERSE registration order: catch-all first.
  await mockEverything(page);
  await page.route(/\/api\/zones\/rating-postcodes/, (r) => json(r, 200, { response: ZONES }));
  await page.route(/\/api\/bulk-polygons(\?.*)?$/, (r) => {
    if (r.request().method() !== 'GET') return r.fallback();
    const memberships = placed
      ? [{ id: 900, postcodeGroupId: 11, postcodeGroupName: 'Std Regional', depotId: 4, depotName: 'Hamilton', zone: 6 }]
      : [];
    return json(r, 200, { response: [polygon({ zoneMemberships: memberships })] });
  });
  await page.route(/\/api\/bulk-polygons\/1\/zones$/, (r) => {
    posted.push(r.request().postDataJSON());
    if (addToZone.status === 200) placed = true;
    return json(r, addToZone.status, addToZone.body);
  });
  return posted;
}

async function openAddToZone(page: Page) {
  await page.goto('/polygon-builder');
  const row = page.getByTestId('pb-polygon-row').first();
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.getByRole('button', { name: '+ Add to zone' }).click();
  const group = row.locator('select').nth(0);
  // The zone list is prefetched 800 ms after mount.
  await expect(group.locator('option', { hasText: 'Hamilton / Std Regional' })).toHaveCount(1, { timeout: 10_000 });
  await group.selectOption({ label: 'Hamilton / Std Regional' });
  await row.locator('select').nth(1).selectOption({ label: 'Zone 6' });
  await row.getByRole('button', { name: 'Add', exact: true }).click();
  return row;
}

test('(a) a long polygon name wraps to two 14px / 600 lines, is clamped there, and keeps the full name in the tooltip', async ({ page }) => {
  expect(LONG_NAME.length).toBeGreaterThan(50);
  await mockPolygonBuilder(page, { status: 200, body: { response: null } });
  await page.goto('/polygon-builder');

  const button = page.locator('[data-pb-row-name="1"]');
  await expect(button).toBeVisible({ timeout: 15_000 });
  expect(await button.getAttribute('title')).toMatch(new RegExp(`^${LONG_NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n`));

  // The element whose text is the name, wherever it sits inside the button.
  const name = button.getByText(LONG_NAME, { exact: true });
  await expect(name).toBeVisible();
  const m = await name.evaluate((el) => {
    const cs = getComputedStyle(el);
    const lineHeight = parseFloat(cs.lineHeight);
    // Count the lines whose middle sits inside the visible box. Since the
    // Mantine 9 upgrade (96df5ef1) the clamped box measures about 1.6 line
    // heights in this Chromium while still showing two whole lines, so its
    // height alone no longer says how many lines the operator sees.
    const box = el.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(el);
    const mids = new Set<number>();
    for (const r of Array.from(range.getClientRects())) mids.add(Math.round(r.top + r.height / 2));
    const visibleLines = [...mids].filter((y) => y > box.top && y < box.bottom).length;
    return {
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      lineHeight,
      visibleLines,
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
    };
  });

  expect(m.fontSize).toBe('14px');
  expect(m.fontWeight).toBe('600');
  expect(Number.isFinite(m.lineHeight)).toBe(true);
  // Two lines showing, not one and not the five or so the full name needs.
  expect(m.visibleLines).toBe(2);
  // Clamped: the rest of the name is there but hidden.
  expect(m.scrollHeight).toBeGreaterThan(m.clientHeight + m.lineHeight / 2);
});

test('(b) Add to zone refused by the server shows its message verbatim', async ({ page }) => {
  const posted = await mockPolygonBuilder(page, { status: 400, body: { message: REFUSAL } });
  const row = await openAddToZone(page);

  await expect(row.getByText(REFUSAL, { exact: true })).toBeVisible();
  expect(posted).toEqual([{ postcodeGroupId: 11, zone: 6 }]);
  // The picker stays open so the operator can pick another zone.
  await expect(row.getByRole('button', { name: 'Add', exact: true })).toBeVisible();
});

test('(c) Add to zone for a shape that only touches its neighbour succeeds and lists the zone', async ({ page }) => {
  const posted = await mockPolygonBuilder(page, {
    status: 200,
    body: { response: { id: 900, postcodeGroupId: 11, postcodeGroupName: 'Std Regional', depotId: 4, depotName: 'Hamilton', zone: 6 } },
  });
  const row = await openAddToZone(page);

  await expect(row.getByText('Zone 6 in Hamilton / Std Regional', { exact: true })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0);
  await expect(row.getByText(/overlaps/)).toHaveCount(0);
  expect(posted).toEqual([{ postcodeGroupId: 11, zone: 6 }]);
});

// (d) The polygon card (fix round 4 R2). Layer and Zone values were an inline
//     span with `truncate`, which neither wraps nor ellipsises inline, so a
//     long layer or zone list ran out of the 320px card. They now wrap inside
//     it. The title wraps to two lines and clamps (like the list name), and
//     the Edit shape / Zoom buttons never shrink; the Updated text wraps.
//     The card opens from the list name, so no map is needed.
const LONG_LAYER = 'WaikatoCorridorsSouthernRuralFeederRoutesLayer and the rest of the layer name';
const MEMBERSHIPS = [
  { id: 901, postcodeGroupId: 11, postcodeGroupName: 'Std Regional Hamilton Overnight Freight', depotId: 4, depotName: 'Hamilton', zone: 5 },
  { id: 902, postcodeGroupId: 12, postcodeGroupName: 'Medical Courier Same Day Waikato Region', depotId: 4, depotName: 'Hamilton', zone: 6 },
];

test('(d) the polygon card keeps long Layer, Zone and title text inside the card and its buttons unclipped', async ({ page }) => {
  await applyUserOverride(page, { googleMapsKey: 'e2e-fake-key' });
  await page.route(/maps\.googleapis\.com/, (r) => r.abort());
  await mockEverything(page);
  await page.route(/\/api\/bulk-polygons(\?.*)?$/, (r) => json(r, 200, {
    response: [polygon({ layer: LONG_LAYER, zoneMemberships: MEMBERSHIPS, lastModifiedUtc: '2026-12-10T09:15:00Z', updatedBy: 'kevin' })],
  }));
  await page.goto('/polygon-builder');
  await page.locator('[data-pb-row-name="1"]').click({ timeout: 15_000 });

  const card = page.getByTestId('pb-polygon-card');
  await expect(card).toBeVisible();
  const cardBox = (await card.boundingBox())!;
  const right = cardBox.x + cardBox.width;

  const zoneText = MEMBERSHIPS.map((m) => `${m.postcodeGroupName} - Zone ${m.zone}`).join(', ');
  for (const [cell, text] of [['pb-polygon-card-layer', LONG_LAYER], ['pb-polygon-card-zone', zoneText]] as const) {
    const value = card.getByTestId(cell).getByText(text, { exact: true });
    await expect(value).toBeVisible();
    const m = await value.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { right: r.right, height: r.height, lineHeight: parseFloat(getComputedStyle(el).lineHeight),
        scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
    });
    // Inside the card, all of it readable: wrapped onto several lines, nothing clipped.
    expect(m.right, cell).toBeLessThanOrEqual(right);
    expect(m.height, cell).toBeGreaterThan(m.lineHeight * 1.5);
    expect(m.scrollWidth, cell).toBeLessThanOrEqual(m.clientWidth);
    expect(m.scrollHeight, cell).toBeLessThanOrEqual(m.clientHeight);
  }

  const title = card.getByTestId('pb-polygon-card-name');
  expect(await title.getAttribute('title')).toBe(LONG_NAME);
  const t = await title.evaluate((el) => ({
    height: el.getBoundingClientRect().height, lineHeight: parseFloat(getComputedStyle(el).lineHeight),
    scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
  }));
  expect(t.height).toBeGreaterThan(t.lineHeight * 2 - 2);
  expect(t.height).toBeLessThan(t.lineHeight * 2 + 2);
  expect(t.scrollHeight).toBeGreaterThan(t.clientHeight + t.lineHeight / 2);

  for (const name of ['Edit shape', 'Zoom']) {
    const b = await card.getByRole('button', { name, exact: true }).evaluate((el) => {
      // Mantine clips the label span, not the button, so measure both.
      const label = el.querySelector('.mantine-Button-label') ?? el;
      return { right: el.getBoundingClientRect().right, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
        labelScroll: label.scrollWidth, labelClient: label.clientWidth };
    });
    expect(b.scrollWidth, name).toBe(b.clientWidth);
    expect(b.labelScroll, name).toBe(b.labelClient);
    expect(b.right, name).toBeLessThanOrEqual(right);
  }
  const updated = await card.getByTestId('pb-polygon-card-updated').evaluate((el) => el.getBoundingClientRect().right);
  expect(updated).toBeLessThanOrEqual(right);
  await page.screenshot({ path: 'test-results/polygon-card-long-text.png', clip: cardBox });
});
