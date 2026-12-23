import { useQuery } from "@tanstack/react-query";
import { clientForSessionHost } from "../lib/host-clients";
import type { WorkspaceSession } from "../types/workspace";
import { useSessionScmSummary, type SessionPRSummary } from "./useSessionScmSummary";

/** The daemon sends Go's zero time, not nothing, for checks it has never read. */
function checksSettled({ ci, ciObservedAt }: SessionPRSummary): boolean {
	return Date.parse(ciObservedAt ?? "") > 0 && ci.state !== "failing" && ci.state !== "pending" &&
		ci.checks.every((check) => check.status === "passed" || check.status === "skipped");
}

export function isValidatedDraft(pr: SessionPRSummary, reportedDone: boolean): boolean {
	return pr.state === "draft" && reportedDone && checksSettled(pr);
}

/** The worker's latest report when it says done and the agent has not resumed. */
export function useDoneReport(session: WorkspaceSession, hostId: string | undefined, enabled: boolean) {
	const report = useQuery({
		queryKey: ["session-latest-report", hostId ?? "", session.id],
		enabled,
		// Reports raise no change event.
		refetchInterval: 10_000,
		queryFn: async () => {
			const { data, error } = await clientForSessionHost(hostId).GET("/api/v1/reports", {
				params: { query: { projectId: session.workspaceId, sessionId: [session.id] } },
			});
			if (error) throw error;
			// Oldest first; a report without a state only attaches outputs.
			return data?.reports.findLast((entry) => entry.state) ?? null;
		},
	}).data;
	return report?.state === "done" && session.activity?.state !== "active" ? report : undefined;
}

/** True when the daemon reports a settled draft and every draft pull request of the session is validated. */
export function useValidatedDraft(session: WorkspaceSession, enabled = true): boolean {
	// Cloud sessions file no reports with this daemon.
	const candidate = enabled && session.kind !== "orchestrator" && !session.cloud && !session.reviewing && session.displayStatus === "Draft" && Boolean(session.prs?.some((pr) => pr.state === "draft"));
	const summary = useSessionScmSummary(session.id, candidate, undefined, false, session.hostId).data;
	const reportedDone = Boolean(useDoneReport(session, session.hostId, candidate));
	const drafts = summary?.prs.filter((pr) => pr.state === "draft") ?? [];
	return candidate && drafts.length > 0 && drafts.every((pr) => isValidatedDraft(pr, reportedDone));
}
