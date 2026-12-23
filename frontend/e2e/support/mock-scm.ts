import type { Page } from "@playwright/test";
import { mockSessionScmSummaries } from "../../src/renderer/lib/mock-data";
import { installFakeBridge } from "./fake-bridge";

const FAKE_DAEMON_PORT = 8080;

/**
 * Browser mode has no daemon, so no SCM details are ever requested. A fake ready
 * daemon makes the renderer ask for them. Every other request is refused here, so
 * nothing can reach a real service on the port.
 */
export async function serveMockScmSummary(page: Page, sessionId: string) {
	const answers: Record<string, unknown> = {
		[`/api/v1/sessions/${sessionId}/pr`]: { prs: mockSessionScmSummaries[sessionId], linkedPrs: [] },
		[`/api/v1/sessions/${sessionId}/reviews`]: { reviewerHandleId: "", reviews: [], runs: [], activeReviewers: [] },
	};
	await installFakeBridge(page, { daemonPort: FAKE_DAEMON_PORT });
	await page.route(`http://127.0.0.1:${FAKE_DAEMON_PORT}/**`, (route) => {
		const json = answers[new URL(route.request().url()).pathname];
		return route.fulfill(json ? { json } : { status: 502 });
	});
}
