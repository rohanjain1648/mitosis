import { test, expect } from "@playwright/test";

test("live: header rate above 0 within 5 s, snapshot time advances, Flash sale changes the scenario", async ({ page }) => {
  await page.goto("/");
  const rate = page.getByTestId("header-rate");
  await expect.poll(async () => Number((await rate.textContent())?.replace(/[^0-9.]/g, "") || 0), { timeout: 5000 }).toBeGreaterThan(0);
  const at = page.getByTestId("snapshot-at");
  const first = Number(await at.getAttribute("data-at"));
  await expect.poll(async () => Number(await at.getAttribute("data-at")), { timeout: 3000 }).toBeGreaterThan(first);
  await page.getByRole("button", { name: /flash sale/i }).click();
  await expect(page.getByTestId("scenario")).toHaveText(/flash-sale/i, { timeout: 5000 });
  await page.getByRole("button", { name: /steady/i }).click();
  await expect(page.getByTestId("scenario")).toHaveText(/steady/i, { timeout: 5000 });
});

test("topology: splitting fraud from its nucleus shows mitosis into at least 3 cells", async ({ page }) => {
  await page.goto("/");
  const field = page.getByTestId("topology");
  await expect.poll(async () => Number(await field.getAttribute("data-cells")), { timeout: 10000 }).toBeGreaterThanOrEqual(1);
  // The nucleus list mirrors the canvas for keyboard and assistive tech; it opens the same details as a click.
  const nucleus = page.getByRole("button", { name: /^fraud nucleus/i }).first();
  await nucleus.focus();
  await page.keyboard.press("Enter");
  const details = page.getByRole("dialog", { name: /fraud/i });
  await expect(details).toContainText(/python/i);
  await expect(details.getByRole("link", { name: /vision/i })).toHaveAttribute("href", /^http:\/\/localhost:\d+\/GV$/);
  await details.getByRole("button", { name: /split into 2 replicas/i }).click();
  await expect.poll(async () => Number(await field.getAttribute("data-cells")), { timeout: 60000 }).toBeGreaterThanOrEqual(3);
  // Settled once no worker hosts fraud any more (the draining worker has gone).
  await expect(page.getByRole("button", { name: /^fraud nucleus, in worker/i })).toHaveCount(0, { timeout: 60000 });
  await expect(page.getByRole("status")).toContainText(/split fraud/i);
  await page.waitForTimeout(1600); // let the mitosis animation finish before the still
  await page.screenshot({ path: "../../docs/media/split.png" });

  // Drag the first fraud replica's nucleus into the worker: fusion. Positions follow layout.ts (VIEW 1000×690,
  // one worker centred at x 320, the only replica group at mid-height starting at x 625).
  const box = (await page.locator(".topology-canvas").boundingBox())!;
  const k = Math.min(box.width / 1000, box.height / 690);
  const at = (x: number, y: number) => ({ x: box.x + (box.width - 1000 * k) / 2 + x * k, y: box.y + (box.height - 690 * k) / 2 + y * k });
  const from = at(625, 345), to = at(320, 345);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, from.y, { steps: 5 });
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByRole("button", { name: /^fraud nucleus, in worker/i })).toHaveCount(1, { timeout: 60000 });
  await expect(page.getByRole("button", { name: /^fraud nucleus, replica/i })).toHaveCount(0, { timeout: 60000 });
});
