import { expect, test } from "@playwright/test";
import { openInspector } from "./support/open-inspector";

// dev:web (VITE_NO_ELECTRON=1) serves lib/mock-data.ts. The "demo-review-stack"
// session carries three PRs: #319 open, #320 draft, #321 merged.

test("the inspector rail stacks every MR a session owns, actionable-first", async ({ page }) => {
	await page.goto("/#/projects/ao-demo/sessions/demo-review-stack");

	const inspector = await openInspector(page);

	// Plural heading reflects the stack size.
	await expect(inspector.getByText("Merge requests (3)")).toBeVisible();

	// One card per PR, ordered open → draft → merged (the merged base sinks).
	// Scope to the cards: the Activity timeline also renders "Opened PR #n".
	const cards = inspector.getByRole("article").getByText(/^MR #\d+$/);
	await expect(cards).toHaveText(["MR #319", "MR #320", "MR #321"]);
});
