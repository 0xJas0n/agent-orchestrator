import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sessionScmSummaryQueryKey, type SessionPRSummary } from "../../hooks/useSessionScmSummary";
import { noPRDetails } from "../../lib/pr-display";
import type { WorkspaceSession } from "../../types/workspace";
import { SessionStatusDot } from "../Sidebar";
import { ReadyForReviewCards } from "./ReadyForReviewCards";

const api = vi.hoisted(() => ({ GET: vi.fn(), POST: vi.fn() }));
vi.mock("../../lib/api-client", async (importOriginal) => ({ ...await importOriginal<typeof import("../../lib/api-client")>(), apiClient: api }));

const pr = (number: number, change: Partial<SessionPRSummary> = {}) => ({
	...noPRDetails(), url: `https://github.com/o/r/pull/${number}`, number, title: `Change ${number}`, state: "draft", provider: "github", repo: "o/r",
	ci: { state: "unknown", failingChecks: [], checks: [], autoInjectCI: false }, mergeability: { state: "mergeable", prUrl: "" }, ciObservedAt: "2026-12-01T00:00:00Z",
	...change,
}) as unknown as SessionPRSummary;

const session = { id: "s-1", workspaceId: "p-1", kind: "worker", activity: { state: "idle" } } as unknown as WorkspaceSession;

let prs: SessionPRSummary[];
let reports: { state?: string; note?: string }[];

function renderCards() {
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(<QueryClientProvider client={queryClient}><ReadyForReviewCards session={session} /></QueryClientProvider>);
	return queryClient;
}

beforeEach(() => {
	reports = [{ state: "done", note: "Typecheck and tests pass." }, { note: undefined }];
	api.GET.mockReset().mockImplementation(async (path: string) => ({ data: path === "/api/v1/reports" ? { reports } : { prs, linkedPrs: [] } }));
	api.POST.mockReset();
});

describe("ReadyForReviewCards", () => {
	it("offers each settled draft, says when no checks ran, and marks only the clicked one ready", async () => {
		const passed = { state: "passing" as const, failingChecks: [], checks: [{ name: "test", status: "passed" as const }], autoInjectCI: false };
		const pending = { ...passed, state: "pending" as const, checks: [{ name: "test", status: "queued" as const }] };
		prs = [pr(1), pr(2, { ci: passed }), pr(3, { ci: pending }), pr(4, { state: "open" }), pr(5, { ciObservedAt: "0001-01-01T00:00:00Z" })];
		api.POST.mockImplementation(async () => {
			prs = prs.map((entry) => entry.number === 1 ? { ...entry, state: "open" as const } : entry);
			return { data: { state: "open", stateChangedAt: "2026-12-02T00:00:00Z" } };
		});
		renderCards();

		const buttons = await screen.findAllByRole("button", { name: "Ready for review" });
		expect(buttons).toHaveLength(2);
		expect(screen.getByText("No checks ran on this request.")).toBeInTheDocument();
		expect(screen.getByText("1 check passed")).toBeInTheDocument();
		expect(api.POST).not.toHaveBeenCalled();

		await userEvent.click(buttons[0]);
		expect(api.POST).toHaveBeenCalledWith("/api/v1/prs/{id}/state", { params: { path: { id: "1" } }, body: { prUrl: prs[0].url, action: "ready" } });
		expect(await screen.findByText("Marked ready for review:")).toBeInTheDocument();
		expect(screen.getAllByRole("button", { name: "Ready for review" })).toHaveLength(1);
	});

	it("shows a failure, and drops the card when the request leaves draft outside the app", async () => {
		prs = [pr(1)];
		api.POST.mockResolvedValue({ error: { code: "SCM_REJECTED", message: "GitHub refused" } });
		const queryClient = renderCards();

		await userEvent.click(await screen.findByRole("button", { name: "Ready for review" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("GitHub refused");

		queryClient.setQueryData(sessionScmSummaryQueryKey("s-1"), { prs: [pr(1, { state: "open" })], linkedPrs: [] });
		await waitFor(() => expect(screen.queryByText("Change 1")).not.toBeInTheDocument());
		expect(screen.queryByText("Marked ready for review:")).not.toBeInTheDocument();
	});

	it("tints the sidebar dot of a validated draft and drops the tint once it leaves draft", async () => {
		prs = [pr(1)];
		const row = { ...session, status: "draft", displayStatus: "Draft", prs: [{ state: "draft" }] } as unknown as WorkspaceSession;
		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		render(<QueryClientProvider client={queryClient}><SessionStatusDot indicator={null} session={row} /></QueryClientProvider>);

		const dot = await screen.findByRole("img", { name: "Validated, draft" });
		expect(dot.querySelector(".border-status-validating, .bg-status-validating")).not.toBeNull();

		queryClient.setQueryData(sessionScmSummaryQueryKey("s-1"), { prs: [pr(1, { state: "open" })], linkedPrs: [] });
		await waitFor(() => expect(screen.queryByRole("img", { name: "Validated, draft" })).not.toBeInTheDocument());
	});

	it("stays away until the latest report is done", async () => {
		prs = [pr(1)];
		reports = [{ state: "done", note: "Done." }, { state: "needs_input", note: "Which base?" }];
		renderCards();

		await waitFor(() => expect(api.GET).toHaveBeenCalledWith("/api/v1/reports", expect.anything()));
		expect(screen.queryByRole("button", { name: "Ready for review" })).not.toBeInTheDocument();
	});
});
