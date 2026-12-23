import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { CircleCheck, CircleDashed, ClipboardCheck } from "@/components/app-icons";
import { useSessionScmSummary, type SessionPRSummary } from "../../hooks/useSessionScmSummary";
import { clientForSessionHost } from "../../lib/host-clients";
import { prBrowserUrl } from "../../lib/pr-display";
import { cn } from "../../lib/utils";
import type { WorkspaceSession } from "../../types/workspace";
import { usePRStateChange } from "../PRActions";
import { ProductExternalLink } from "../ProductExternalLink";
import { Button } from "../ui/button";
import { ExpandableText } from "./ExpandableText";

const CARD = "rounded-(--radius-chat-composer) border border-status-ready bg-surface p-3 text-sm shadow-sm";

/** The daemon sends Go's zero time, not nothing, for checks it has never read. */
function checksSettled({ ci, ciObservedAt }: SessionPRSummary): boolean {
	return Date.parse(ciObservedAt ?? "") > 0 && ci.state !== "failing" && ci.state !== "pending" &&
		ci.checks.every((check) => check.status === "passed" || check.status === "skipped");
}

/**
 * Asks the person to check a finished task's validation while its pull request
 * is still a draft. Shown state is derived from the worker's report and the
 * PR's facts on every read; nothing is stored.
 */
export function ReadyForReviewCards({ session, hostId }: { session: WorkspaceSession; hostId?: string }) {
	const { t } = useTranslation();
	// Cloud sessions file no reports with this daemon.
	const worker = session.kind !== "orchestrator" && !session.cloud;
	const prs = useSessionScmSummary(session.id, worker, undefined, false, hostId).data?.prs ?? [];
	const report = useQuery({
		queryKey: ["session-latest-report", hostId ?? "", session.id],
		enabled: worker && prs.some((pr) => pr.state === "draft"),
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
	if (!worker || prs.length === 0) return null;
	const done = report?.state === "done" && session.activity?.state !== "active" ? report : undefined;
	return (
		<div role="region" aria-label={t("chat.readyForReview.region")} className="flex max-h-80 flex-col gap-2 overflow-y-auto empty:hidden">
			{prs.map((pr) => (
				<ReadyForReviewCard key={pr.url} pr={pr} note={done?.note} reportedDone={Boolean(done)} sessionId={session.id} hostId={hostId} />
			))}
		</div>
	);
}

function ReadyForReviewCard({ pr, note, reportedDone, sessionId, hostId }: { pr: SessionPRSummary; note?: string; reportedDone: boolean; sessionId: string; hostId?: string }) {
	const { t } = useTranslation();
	const { change } = usePRStateChange(pr, sessionId, hostId);
	const link = (
		<ProductExternalLink className="text-foreground underline underline-offset-2" href={prBrowserUrl(pr)}>
			{pr.repo} #{pr.number}
		</ProductExternalLink>
	);

	if (pr.state !== "draft") {
		if (pr.state !== "open" || !change.isSuccess) return null;
		return (
			<div role="status" className={cn(CARD, "flex shrink-0 items-center gap-2")}>
				<CircleCheck aria-hidden="true" className="size-icon-md shrink-0 text-status-ready" />
				<span>{t("chat.readyForReview.done")}</span>
				{link}
			</div>
		);
	}
	if (!reportedDone || !checksSettled(pr)) return null;

	const passed = pr.ci.checks.filter((check) => check.status === "passed").length;
	const skipped = pr.ci.checks.length - passed;
	const ChecksIcon = passed > 0 ? CircleCheck : CircleDashed;
	return (
		<div data-ready-for-review={pr.number} className={cn(CARD, "flex shrink-0 flex-col gap-2")}>
			<div className="flex items-center gap-2 font-medium">
				<ClipboardCheck aria-hidden="true" className="size-icon-md shrink-0 text-status-ready" />
				{t("chat.readyForReview.title")}
			</div>
			<p className="m-0 min-w-0 wrap-anywhere">
				{link} <span className="text-muted-foreground">{pr.title}</span>
			</p>
			<p className="m-0 flex items-center gap-1.5">
				<ChecksIcon aria-hidden="true" className={cn("size-icon-sm shrink-0", passed > 0 ? "text-success" : "text-caution")} />
				{passed > 0 ? t("chat.readyForReview.passed", { count: passed }) : t("chat.readyForReview.noChecks")}
				{skipped > 0 ? <span className="text-muted-foreground">{t("chat.readyForReview.skipped", { count: skipped })}</span> : null}
			</p>
			{note ? (
				<div className="min-w-0">
					<p className="m-0 text-xs text-muted-foreground">{t("chat.readyForReview.report")}</p>
					<ExpandableText as="p" clamp="line-clamp-3" text={note} className="m-0 wrap-anywhere">{note}</ExpandableText>
				</div>
			) : null}
			<div className="flex flex-wrap items-center gap-2">
				<Button loading={change.isPending} loadingLabel={t("chat.readyForReview.marking")} onClick={() => change.mutate("ready")} size="sm" type="button">
					{t("pr.state.action.ready")}
				</Button>
				{change.error ? <p role="alert" className="m-0 text-xs text-error">{change.error.message}</p> : null}
			</div>
		</div>
	);
}
