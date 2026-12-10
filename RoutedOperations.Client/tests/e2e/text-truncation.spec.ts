import { test, expect } from '@playwright/test';
import { mockEverything } from './fixtures/npSession';

// Text that should end in an ellipsis must stay inside its box (fix round 4,
// R3). Every `<Text component="span" truncate>` site was measured in a real
// browser with deliberately long text; only MultiSelectPill was broken. Its
// wrapper was an unbounded inline-block, and the nowrap summary set its width,
// so a long selected label pushed the pill far past its container instead of
// ending in "...". jsdom cannot lay text out, so only a browser can check this.

const LONG = 'A deliberately long client name that is much wider than the box the pill sits in';

test('MultiSelectPill: a long selected label ends in an ellipsis inside its box', async ({ page }) => {
  await mockEverything(page);
  await page.goto('/polygon-builder');
  await page.evaluate(async (label) => {
    const host = document.createElement('div');
    host.id = 'pill-host';
    host.style.cssText = 'position:fixed;top:40px;left:40px;width:260px;z-index:99999';
    document.body.appendChild(host);
    const mod = await import(/* @vite-ignore */ '/tests/e2e/fixtures/mountMultiSelectPill.tsx');
    mod.mount(host, label);
  }, LONG);

  const summary = page.locator('#pill-host').getByText(LONG, { exact: true });
  await expect(summary).toBeVisible();
  const m = await summary.evaluate((el) => {
    const host = document.getElementById('pill-host')!;
    const button = el.closest('button')!;
    const cs = getComputedStyle(el);
    return {
      hostRight: host.getBoundingClientRect().right,
      buttonRight: button.getBoundingClientRect().right,
      textOverflow: cs.textOverflow,
      overflowX: cs.overflowX,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    };
  });

  // The pill stays inside its box ...
  expect(m.buttonRight).toBeLessThanOrEqual(m.hostRight + 0.5);
  // ... and the label is cut with an ellipsis, not shown in full.
  expect(m.scrollWidth).toBeGreaterThan(m.clientWidth);
  expect(m.overflowX).toBe('hidden');
  expect(m.textOverflow).toBe('ellipsis');
});
