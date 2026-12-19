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
