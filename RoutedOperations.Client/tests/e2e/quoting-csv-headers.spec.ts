import { test, expect, type Page, type Route } from '@playwright/test';
import { mockEverything } from './fixtures/npSession';

// Quoting upload: header names with spaces are read, a file missing the
// columns pricing needs is stopped before upload, the results table shows
// the contact, and a server that is not set up for pricing says so plainly.
// Every /api call is mocked; no backend or database is needed.

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const summary = { total: 1, priced: 1, failed: 0, pending: 0, totalAmount: 15.25, averageAmount: 15.25, running: 0 };

async function mockQuoting(page: Page, opts: { priceStatus?: number } = {}) {
  const uploads: unknown[] = [];
  // Registered first so the specific matchers below win (reverse order).
  await mockEverything(page);
  await page.route(/\/api\/quote\/sets$/, (r) =>
    json(r, { response: [{ quoteSetCode: 'SET1', jobCount: 1 }] }));
  await page.route(/\/api\/quote\/sets\/SET1\/jobs$/, (r) =>
    json(r, {
      response: {
        summary,
        jobs: [{
          quoteJobId: 1, customer: 'Acme', toAddress: '5 Smith St', toSuburb: 'Darwin', toPostCode: '0800',
          toContact: 'Front desk', amount: 15.25, speedId: 3, error: null, pending: false,
        }],
      },
    }));
  await page.route(/\/api\/quote\/upload$/, async (r) => {
    uploads.push(r.request().postDataJSON());
    return json(r, { response: { quoteSetCode: 'SET1', rowsUploaded: 1 } });
  });
  await page.route(/\/api\/quote\/price$/, (r) =>
    opts.priceStatus
      ? json(r, { message: "Pricing isn't set up on this server. Contact support." }, opts.priceStatus)
      : json(r, { response: { quoteSetCode: 'SET1', total: 1 } }, 202));
  await page.route(/\/api\/clients\/search/, (r) =>
    json(r, { clients: [{ id: 5, code: 'ACME', name: 'Acme Ltd', isUsTenant: false }], isInternal: true, isUsTenant: false }));
  await page.route(/\/api\/clients\/5\/settings$/, (r) =>
    json(r, { settings: { speeds: [{ id: 3, name: 'Standard' }] } }));
  return uploads;
}

const pasteBox = (page: Page) => page.getByLabel('Or paste CSV');
const uploadButton = (page: Page) => page.getByRole('button', { name: 'Upload', exact: true });

test('a file without From columns lists what is missing and cannot be uploaded', async ({ page }) => {
  await mockQuoting(page);
  await page.goto('/quoting');

  await pasteBox(page).fill(
    'Job Number,Box code,To Contact,To Address,To Suburb,To Postcode,To City,Delivery instructions,delivery date,Items,Notes,Phone\n' +
    'J1,B1,Front desk,5 Smith St,Darwin,0800,Darwin,,,1,,');

  await expect(page.getByTestId('quote-csv-missing')).toContainText('From address, From suburb, From postcode');
  await expect(page.getByTestId('quote-csv-unrecognised')).toContainText('Job Number');
  await expect(uploadButton(page)).toBeDisabled();
});

test('headers with spaces are read, uploaded, and the contact shows in the results', async ({ page }) => {
  const uploads = await mockQuoting(page);
  await page.goto('/quoting');

  await page.getByLabel('Quote set code').fill('SET1');
  await pasteBox(page).fill(
    'From Address,From Suburb,From Postcode,To Address,To Suburb,To Postcode,To Contact\n' +
    '1 George St,Sydney,2000,5 Smith St,Darwin,0800,Front desk');

  await expect(page.getByTestId('quote-csv-missing')).toHaveCount(0);
  await expect(uploadButton(page)).toBeEnabled();
  await uploadButton(page).click();

  await expect.poll(() => uploads.length).toBe(1);
  const body = uploads[0] as { rows: Record<string, unknown>[] };
  expect(body.rows[0]).toMatchObject({
    fromAddress: '1 George St', toAddress: '5 Smith St', toSuburb: 'Darwin', toPostCode: '0800', toContact: 'Front desk',
  });

  const table = page.getByRole('table');
  await expect(table.getByRole('columnheader', { name: 'Contact' })).toBeVisible();
  await expect(table.getByRole('cell', { name: 'Front desk' })).toBeVisible();
});

test('a server without pricing settings shows the plain message', async ({ page }) => {
  await mockQuoting(page, { priceStatus: 400 });
  await page.goto('/quoting');

  await page.getByPlaceholder('Search clients (min 3 characters)...').fill('Acm');
  await page.getByRole('option', { name: /ACME/ }).click();
  await page.getByLabel('Service').selectOption({ label: 'Standard' });
  await page.getByRole('button', { name: /^Price 1 job/ }).click();

  await expect(page.getByText("Pricing isn't set up on this server. Contact support.")).toBeVisible();
});

// WCAG contrast of the element's text colour against the nearest painted
// background above it. Colours are read from the computed style, so the
// check follows the real theme variables in each scheme.
async function textContrast(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((el) => {
    const ctx = document.createElement('canvas').getContext('2d')!;
    const rgba = (css: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data);
    };
    let node: Element | null = el;
    let bg = [0, 0, 0, 0];
    while (node && bg[3] === 0) {
      bg = rgba(getComputedStyle(node).backgroundColor);
      node = node.parentElement;
    }
    if (bg[3] === 0) bg = rgba(getComputedStyle(document.body).backgroundColor);
    const fg = rgba(getComputedStyle(el).color);
    const lum = ([r, g, b]: number[]) => {
      const c = [r, g, b].map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  });
}

for (const colour of ['light', 'dark'] as const) {
  test(`the missing-columns line is readable in ${colour} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: colour });
    await mockQuoting(page);
    await page.goto('/quoting');
    await expect(page.locator('html')).toHaveAttribute('data-mantine-color-scheme', colour);

    await pasteBox(page).fill('To Address,To Suburb,To Postcode\n5 Smith St,Darwin,0800');
    await expect(page.getByTestId('quote-csv-missing')).toBeVisible();
    expect(await textContrast(page, 'quote-csv-missing')).toBeGreaterThanOrEqual(4.5);
  });
}
