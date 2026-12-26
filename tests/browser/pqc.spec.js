const { test, expect } = require("@playwright/test");
const { contents, selectFile } = require("../helpers/browserFiles");
const fixture = require("../fixtures/veli-pqc-01.json");

const encrypted = Buffer.from(fixture.fileBase64, "base64");
const file = (name, buffer) => ({ name, mimeType: "application/octet-stream", buffer });

test("imports both PQC key files, rejects a changed signature and opens the original", async ({ page, browserName }) => {
  await page.goto("/?tab=decryption");
  const panel = page.locator("#simple-tabpanel-1");
  if (browserName === "chromium") await expect(panel.locator("#dec-file")).toHaveAttribute("multiple", "");
  const corrupt = Buffer.from(encrypted);
  corrupt[corrupt.length - 1] ^= 1;
  const downloads = [];
  page.on("download", download => downloads.push(download));

  await selectFile(panel, file("changed.enc", corrupt));
  await panel.getByRole("button", { name: "Check file", exact: true }).click();
  await panel.locator('input[accept^=".public"]').setInputFiles(file("veli1.public", Buffer.from(fixture.senderPublic + "\n")));
  await panel.locator('input[accept^=".private"]').setInputFiles(file("veli1.private", Buffer.from(fixture.recipientPrivate)));
  await expect(panel.getByText(/Compare this fingerprint/)).toBeVisible();
  const check = panel.getByRole("button", { name: /^(Check keys|Decrypt file)$/ });
  await check.click();
  await expect(panel.getByText(/Could not verify the keys or file/)).toBeVisible();
  expect(downloads).toHaveLength(0);

  await panel.getByRole("button", { name: "Back", exact: true }).click();
  await panel.getByRole("button", { name: "Remove file: changed.enc", exact: true }).click();
  await selectFile(panel, file("original.enc", encrypted));
  await panel.getByRole("button", { name: "Check file", exact: true }).click();
  await check.click();
  const download = page.waitForEvent("download");
  await panel.getByRole("button", { name: /^(Decrypt & download|Download decrypted file)$/ }).click();
  expect(await contents(await download)).toEqual(Buffer.from(fixture.plaintext));
});

test("mixing v2 public-key and PQC files stops before asking for credentials", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Multi-file streaming path");
  await page.goto("/?tab=decryption");
  const panel = page.locator("#simple-tabpanel-1");
  const input = panel.locator("#dec-file");
  await expect(input).toHaveAttribute("multiple", "");
  await input.setInputFiles([file("new.enc", encrypted), file("legacy.enc", Buffer.from("hTWKbfoikeg"))]);
  await panel.getByRole("button", { name: "Check file", exact: true }).click();
  await expect(panel.getByText(/in separate batches/)).toBeVisible();
  await expect(panel.locator("#decrypt-private-key-input")).toHaveCount(0);
});
