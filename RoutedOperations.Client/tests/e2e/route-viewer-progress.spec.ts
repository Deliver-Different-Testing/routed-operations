import { expect, test, type Locator } from '@playwright/test';
import { job, mockWillCall, routeRun, RUN_DATE } from './fixtures/willCallMocks';

// Read the rasterised centre line. A width assertion alone passed when the
// old bar was hidden behind its card. Compare painted pixels to the actual
// theme colour so the check works with both light and dark backgrounds.
async function paintedPercent(bar: Locator) {
  const png = await bar.screenshot({ animations: 'disabled' });
  return bar.evaluate(async (track, data) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = getComputedStyle(track.firstElementChild!).backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    const colour = ctx.getImageData(0, 0, 1, 1).data;
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, Math.floor(image.height / 2), image.width, 1).data;
    let filled = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if ([0, 1, 2].every(k => Math.abs(pixels[i + k] - colour[k]) < 4)) filled++;
    }
    return 100 * filled / image.width;
  }, png.toString('base64'));
}

for (const colour of ['light', 'dark'] as const) {
  test(`depot and run progress is painted in ${colour} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: colour });
    await page.setViewportSize({ width: colour === 'dark' ? 1280 : 1680, height: 1080 });
    const regions = [0, 30, 60, 90, 100].map((percent, i) => ({
      regionId: i + 1, region: ['North', 'West', 'Central', 'East', 'South'][i],
      total: 10, pickedUp: 10, sortScan: 10, runScan: 10, toDo: 10 - percent / 10,
      percent, class: ['red', 'red', 'orange', 'yellow', 'green'][i], active: true,
    }));
    await mockWillCall(page, {
      runs: [routeRun(1, 'Harbour', { jobs: 10, incompleteJobs: 1 })],
      jobsByRun: {},
    });
    await page.route('**/runs/overview?*', r => r.fulfill({ json: { response: regions } }));
    await page.goto(`/route-viewer?runDate=${RUN_DATE}`);
    await expect(page.locator('html')).toHaveAttribute('data-mantine-color-scheme', colour);
    for (const { region, percent } of regions) {
      const bar = page.getByRole('progressbar', { name: region + ' jobs done' });
      await expect(bar).toHaveAttribute('aria-valuenow', String(percent / 10));
      expect(Math.abs(await paintedPercent(bar) - percent)).toBeLessThan(2);
    }
    await expect(page.getByText('Regions complete').locator('..')).toContainText('1');
    const run = page.getByRole('progressbar', { name: 'Harbour jobs done' });
    // On the 76px run track the two rounded ends can cost up to four pixels.
    expect(Math.abs(await paintedPercent(run) - 90)).toBeLessThan(6);
    await page.getByRole('button', { name: 'Scans', exact: true }).click();
    await expect(page.getByRole('row', { name: /^South/ }).getByRole('cell')).toHaveCount(6);
    const east = page.getByRole('progressbar', { name: 'East jobs done' });
    expect(Math.abs(await paintedPercent(east) - 90)).toBeLessThan(2);
  });
}

test('sorts runs and jobs by stage, keeps selection and switches direction counts', async ({ page }) => {
  await mockWillCall(page, {
    runs: [
      routeRun(1, 'Airport', { status: 'COMPLETED' }),
      routeRun(2, 'Bay', { status: 'LIVE', jobs: 3, incompleteJobs: 2, totalPickup: 1, incompletePickup: 0 }),
      routeRun(3, 'Creek', { status: 'READY', incompleteJobs: 2 }),
    ],
    jobsByRun: { 2: [
      job(1, 'DEMO1LHP', 2, 'Bay', { jobStatus: 'C' }),
      job(2, 'DEMO2', 2, 'Bay', { jobStatus: 'A' }),
      job(3, 'DEMO3', 2, 'Bay', { jobStatus: 'N' }),
    ] },
  });
  await page.goto(`/route-viewer?runDate=${RUN_DATE}`);
  const runs = page.getByTestId('run-status');
  const jobs = page.getByTestId('job-status');
  const sort = (cells: Locator) => cells.first().locator('xpath=ancestor::table[1]')
    .getByRole('columnheader', { name: /^Status/ });
  await sort(runs).click();
  await expect(runs).toHaveText(['Ready', 'Live', 'Completed']);
  await sort(runs).click();
  await expect(runs).toHaveText(['Completed', 'Live', 'Ready']);
  await page.getByRole('cell', { name: 'Bay', exact: true }).click();
  await sort(jobs).click();
  await expect(jobs).toHaveText(['New', 'Accepted', 'Completed']);
  await sort(jobs).click();
  await expect(jobs).toHaveText(['Completed', 'Accepted', 'New']);
  const bar = page.getByRole('progressbar', { name: 'Bay jobs done' });
  await page.getByRole('button', { name: 'Inbound', exact: true }).click();
  await expect(bar).toHaveAttribute('aria-valuetext', '1 of 1 done, 0 to do');
  await page.getByRole('button', { name: 'Outbound', exact: true }).click();
  await expect(bar).toHaveAttribute('aria-valuetext', '0 of 2 done, 2 to do');
});
