import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";

/**
 * B5/F1: the /alerts page. ADMIN creates a channel and a rule through the UI
 * and deletes them again; VIEWER gets the read-only page. Sessions come from
 * the shared global setup (no extra logins). The rule filters on a
 * nonexistent container name so it never fires during the test.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test.describe("alerts page (ADMIN)", () => {
  test.use({ storageState: path.join(__dirname, ".auth", "admin.json") });

  test("loads with channels, rules and history cards", async ({ page }) => {
    await page.goto("/alerts");
    await expect(page.getByRole("heading", { name: "Alerts" })).toBeVisible();
    await expect(page.getByTestId("channels-card")).toBeVisible();
    await expect(page.getByTestId("rules-card")).toBeVisible();
    await expect(page.getByTestId("history-card")).toBeVisible();
  });

  test("admin creates a channel and a rule through the UI, then deletes both", async ({ page }) => {
    await page.goto("/alerts");
    await expect(page.getByTestId("channels-card")).toBeVisible();

    // Channel: webhook with a hostname URL (save-time validation is format-only).
    await page.getByTestId("button-new-channel").click();
    const channelDialog = page.getByTestId("channel-dialog");
    await expect(channelDialog).toBeVisible();
    await page.getByTestId("input-channel-name").fill("ci-e2e-channel");
    await page.getByTestId("input-channel-url").fill("https://hooks.example.invalid/e2e");
    await page.getByTestId("button-save-channel").click();
    await expect(channelDialog).toBeHidden();
    const channelRow = page.getByTestId(/^channel-row-/).filter({ hasText: "ci-e2e-channel" });
    await expect(channelRow).toBeVisible();

    // Rule: state == exited, filtered to a nonexistent container so it never fires.
    await page.getByTestId("button-new-rule").click();
    const ruleDialog = page.getByTestId("rule-dialog");
    await expect(ruleDialog).toBeVisible();
    await page.getByTestId("input-rule-name").fill("ci-e2e-rule");
    await page.getByTestId("input-rule-threshold").fill("exited");
    await page.getByTestId("input-rule-names").fill("ci-e2e-nonexistent");
    await page.getByTestId("select-rule-channel").click();
    await page.getByRole("option", { name: "ci-e2e-channel" }).click();
    await page.getByTestId("button-save-rule").click();
    await expect(ruleDialog).toBeHidden();
    const ruleRow = page.getByTestId(/^rule-row-/).filter({ hasText: "ci-e2e-rule" });
    await expect(ruleRow).toBeVisible();
    await expect(ruleRow).toContainText("State");

    // Delete both again (cleanup, and proves the delete path).
    await page.getByLabel("Delete rule ci-e2e-rule").click();
    const confirm = page.getByTestId("dialog-delete-alert-item");
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(ruleRow).toBeVisible();
    await page.getByLabel("Delete rule ci-e2e-rule").click();
    await page.getByTestId("button-confirm-delete").click();
    await expect(ruleRow).toBeHidden();
    await page.getByLabel("Delete channel ci-e2e-channel").click();
    await page.getByTestId("button-confirm-delete").click();
    await expect(channelRow).toBeHidden();
  });

  test("the navbar Alerts link opens the page", async ({ page }) => {
    await page.goto("/dashboard");
    await page.getByTestId("button-open-alerts").click();
    await expect(page).toHaveURL(/\/alerts$/);
    await expect(page.getByRole("heading", { name: "Alerts" })).toBeVisible();
  });
});

test.describe("alerts page (VIEWER)", () => {
  test.use({ storageState: path.join(__dirname, ".auth", "viewer.json") });

  test("reads without any edit controls", async ({ page }) => {
    await page.goto("/alerts");
    await expect(page.getByRole("heading", { name: "Alerts" })).toBeVisible();
    await expect(page.getByTestId("channels-card")).toBeVisible();
    await expect(page.getByTestId("button-new-channel")).toBeHidden();
    await expect(page.getByTestId("button-new-rule")).toBeHidden();
    // No edit, delete, test or acknowledge buttons anywhere on the page.
    await expect(page.getByRole("button", { name: "Edit" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Test" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Acknowledge" })).toBeHidden();
    await expect(page.getByRole("button", { name: /Delete/ })).toBeHidden();
  });
});

test.describe("alerts rule switch (B7)", () => {
  test.use({ storageState: path.join(__dirname, ".auth", "admin.json") });

  test("ADMIN turns a rule off and on with the switch; only the enabled field changes", async ({ page }) => {
    await page.goto("/alerts");
    await expect(page.getByTestId("channels-card")).toBeVisible();

    // Channel + rule through the UI, filtered to a nonexistent container so
    // the rule never fires during the test.
    await page.getByTestId("button-new-channel").click();
    await page.getByTestId("input-channel-name").fill("ci-e2e-switch-channel");
    await page.getByTestId("input-channel-url").fill("https://hooks.example.invalid/e2e-switch");
    await page.getByTestId("button-save-channel").click();
    await expect(page.getByTestId("channel-dialog")).toBeHidden();

    await page.getByTestId("button-new-rule").click();
    await page.getByTestId("input-rule-name").fill("ci-e2e-switch-rule");
    await page.getByTestId("input-rule-threshold").fill("exited");
    await page.getByTestId("input-rule-names").fill("ci-e2e-nonexistent");
    await page.getByTestId("select-rule-channel").click();
    await page.getByRole("option", { name: "ci-e2e-switch-channel" }).click();
    await page.getByTestId("button-save-rule").click();
    await expect(page.getByTestId("rule-dialog")).toBeHidden();

    const ruleRow = page.getByTestId(/^rule-row-/).filter({ hasText: "ci-e2e-switch-rule" });
    await expect(ruleRow).toBeVisible();
    const toggle = ruleRow.getByRole("switch", { name: "Enable rule ci-e2e-switch-rule" });
    await expect(toggle).toBeChecked();

    // Off: the row shows the disabled badge and the switch is unchecked.
    await toggle.click();
    await expect(ruleRow).toContainText("disabled");
    await expect(toggle).not.toBeChecked();
    // The rule keeps its other settings: the condition label and threshold
    // are still on the row (the switch sent only the enabled field).
    await expect(ruleRow).toContainText("State");
    await expect(ruleRow).toContainText("exited");

    // On again.
    await toggle.click();
    await expect(ruleRow).not.toContainText("disabled");
    await expect(toggle).toBeChecked();

    // By keyboard: saving must not take the focus away, so a second press
    // switches the rule back.
    await toggle.focus();
    await page.keyboard.press("Space");
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toBeFocused();
    await expect(toggle).not.toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Space");
    await expect(toggle).toBeChecked();
    await expect(toggle).toBeFocused();

    // Cleanup.
    await page.getByLabel("Delete rule ci-e2e-switch-rule").click();
    await page.getByTestId("button-confirm-delete").click();
    await expect(ruleRow).toBeHidden();
    await page.getByLabel("Delete channel ci-e2e-switch-channel").click();
    await page.getByTestId("button-confirm-delete").click();
  });
});

test.describe("alerts rule switch (VIEWER, B7)", () => {
  test.use({ storageState: path.join(__dirname, ".auth", "viewer.json") });

  test("VIEWER sees no switch on any rule", async ({ page }) => {
    await page.goto("/alerts");
    await expect(page.getByTestId("rules-card")).toBeVisible();
    await expect(page.getByRole("switch")).toHaveCount(0);
  });
});
