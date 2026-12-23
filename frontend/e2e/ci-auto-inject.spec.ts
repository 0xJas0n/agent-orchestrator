import { expect, test } from "@playwright/test";
import { openInspector } from "./support/open-inspector";

test("CI auto-injection policy is hidden before an MR exists", async ({ page }) => {
	await page.goto("/#/projects/ao-demo/sessions/demo-working");

	const inspector = await openInspector(page);
	await expect(inspector.getByRole("button", { name: "Branch" })).toBeVisible();
	await expect(inspector.getByRole("switch", { name: "Automatically fix CI failures" })).toHaveCount(0);
});

test("a failing MR with injection disabled keeps its failing checks visible", async ({ page }) => {
	await page.goto("/#/projects/ao-demo/sessions/demo-ci-failed");

	const inspector = await openInspector(page);
	const toggle = inspector.getByRole("switch", { name: "Automatically fix CI failures" });
	await expect(toggle).not.toBeChecked();
	await expect(inspector.getByRole("link", { name: "Checks failing" })).toBeVisible();

	await toggle.click();
	await expect(toggle).toBeChecked();
});
