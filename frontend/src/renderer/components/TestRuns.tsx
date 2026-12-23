import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { CircleAlert, CircleCheck, CircleStop, Loader2, SpinningIcon } from "@/components/app-icons";
import { useBackgroundTaskOutput, useBackgroundTasks, type BackgroundTask } from "../hooks/useBackgroundTasks";
import { fetchActivityOutput } from "../hooks/useConversation";
import { awaitsApproval, isBackgroundLaunch, isTestCommand, parseTestCounts, testVerdict, type TestCounts } from "../lib/test-runs";
import type { ConversationActivity, ConversationItem } from "../types/conversation";
import type { WorkspaceSession } from "../types/workspace";
import { supportsBackgroundTasks } from "./BackgroundTasks";

/** How long a finished run keeps its result on screen. */
export const TEST_RESULT_SHOWN_MS = 15_000;

type TestRun = { key: string; command: string; startedAt?: number } & (
	| { source: "activity"; activity: ConversationActivity }
	| { source: "task"; task: BackgroundTask }
);

// Some providers report a command that is executing as `pending` until it ends.
const isActive = (activity: ConversationActivity) => activity.status === "running" || activity.status === "pending";
const isRunning = (run: TestRun) => (run.source === "activity" ? isActive(run.activity) : run.task.state === "running");

function testRuns(items: readonly ConversationItem[], tasks: readonly BackgroundTask[]): TestRun[] {
	const runs: TestRun[] = [];
	for (const item of items) {
		if (item.kind !== "activity" || item.activityKind !== "command") continue;
		const command = item.detail?.command;
		if (!command || !isTestCommand(command) || isBackgroundLaunch(item) || awaitsApproval(item, items)) continue;
		runs.push({ key: item.id, command, startedAt: Date.parse(item.createdAt), source: "activity", activity: item });
	}
	// A provider may list a command still in the timeline as a task too.
	const inTimeline = new Set(runs.filter(isRunning).map((run) => run.command));
	for (const task of tasks) {
		if (task.kind !== "shell" || !task.command || inTimeline.has(task.command) || !isTestCommand(task.command)) continue;
		const startedAt = task.startedAt ? Date.parse(task.startedAt) : undefined;
		runs.push({ key: `${task.id}:${task.runId ?? ""}`, command: task.command, startedAt, source: "task", task });
	}
	return runs;
}

/** "42s", "3m 05s": seconds keep moving so a long run never looks stuck. */
function formatDuration(ms: number): string {
	const seconds = Math.max(0, Math.floor(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** The test commands the agent is running, pinned above the chat box. */
export function SessionTestRuns({ session, hostId, items }: { session: WorkspaceSession; hostId?: string; items: readonly ConversationItem[] }) {
	const { t } = useTranslation();
	const tasksQuery = useBackgroundTasks(session.id, supportsBackgroundTasks(session), false, hostId);
	// A disabled or failing query keeps its last reading, where a task may still look like it runs.
	const tasks = supportsBackgroundTasks(session) && !tasksQuery.isError ? tasksQuery.data?.tasks : undefined;
	const runs = testRuns(items, tasks ?? []);
	// Only runs seen running show a result, so opening a chat never replays old ones.
	const seen = useRef(new Map<string, number | null>());
	const [, setTick] = useState(0);
	const now = Date.now();
	const shown = runs.flatMap((run) => {
		if (isRunning(run)) {
			seen.current.set(run.key, null);
			return [{ run, endedAt: now }];
		}
		if (!seen.current.has(run.key)) return [];
		const endedAt = seen.current.get(run.key) ?? now;
		seen.current.set(run.key, endedAt);
		return now - endedAt < TEST_RESULT_SHOWN_MS ? [{ run, endedAt }] : [];
	});
	const ticking = shown.length > 0;
	useEffect(() => {
		if (!ticking) return;
		const timer = window.setInterval(() => setTick((tick) => tick + 1), 1_000);
		return () => window.clearInterval(timer);
	}, [ticking]);
	if (!shown.length) return null;
	return (
		<section aria-label={t("testRuns.title")} className="chat-composer-tasks">
			<ul className="chat-composer-tasks-list">
				{shown.map(({ run, endedAt }) => {
					const elapsed = run.startedAt ? formatDuration(endedAt - run.startedAt) : null;
					return run.source === "activity" ? (
						<ActivityRun key={run.key} run={run} activity={run.activity} sessionId={session.id} hostId={hostId} elapsed={elapsed} />
					) : (
						<TaskRun key={run.key} run={run} task={run.task} sessionId={session.id} hostId={hostId} elapsed={elapsed} />
					);
				})}
			</ul>
		</section>
	);
}

type RowProps = { run: TestRun; sessionId: string; hostId?: string; elapsed: string | null };

function ActivityRun({ run, activity, sessionId, hostId, elapsed }: RowProps & { activity: ConversationActivity }) {
	const running = isActive(activity);
	const detail = activity.detail;
	// A timeline page keeps only the ends of a long output; counting needs all of it.
	const full = useQuery({
		queryKey: ["test-run-output", sessionId, hostId ?? "", activity.id, running],
		enabled: detail?.outputBytes !== undefined,
		queryFn: async () => (await fetchActivityOutput(sessionId, hostId, activity.sequence, activity.id)) ?? "",
		refetchInterval: running ? 2_000 : false,
		placeholderData: (previous: string | undefined) => previous,
		retry: false,
	});
	const complete = !detail?.outputTruncated && (detail?.outputBytes === undefined || full.data !== undefined);
	const counts = parseTestCounts(full.data ?? detail?.output ?? "", complete);
	return <Row command={run.command} counts={counts} elapsed={elapsed} verdict={running ? null : testVerdict(run.command, activity.status, counts, detail?.exitCode)} />;
}

function TaskRun({ run, task, sessionId, hostId, elapsed }: RowProps & { task: BackgroundTask }) {
	const running = task.state === "running";
	const output = useBackgroundTaskOutput(sessionId, task.id, task.runId, { enabled: true, live: running, over: !running, hostId });
	const { refetch } = output;
	// The last poll can predate the runner's summary.
	useEffect(() => {
		if (!running) void refetch();
	}, [running, refetch]);
	const counts = parseTestCounts(output.data?.output ?? "", !output.data?.truncated);
	return <Row command={run.command} counts={counts} elapsed={elapsed} verdict={running ? null : testVerdict(run.command, task.state, counts)} />;
}

function Row({ command, counts, elapsed, verdict }: { command: string; counts: TestCounts | null; elapsed: string | null; verdict: ReturnType<typeof testVerdict> | null }) {
	const { t } = useTranslation();
	const icon = "size-icon-md shrink-0";
	return (
		<li className="my-0.5 flex h-7 min-w-0 items-center gap-2" data-test-run={verdict ?? "running"}>
			{verdict === null ? <SpinningIcon icon={Loader2} className={`${icon} animate-spin text-muted-foreground motion-reduce:animate-none`} />
				: verdict === "passed" ? <CircleCheck aria-hidden="true" className={`${icon} text-success`} />
					: verdict === "failed" ? <CircleAlert aria-hidden="true" className={`${icon} text-destructive`} />
						: <CircleStop aria-hidden="true" className={`${icon} text-muted-foreground`} />}
			<span role="status" className="shrink-0 text-xs font-medium text-foreground">{t(`testRuns.${verdict ?? "running"}`)}</span>
			<span className="min-w-0 flex-1 truncate font-mono text-caption text-muted-foreground" title={command}>{command}</span>
			{counts ? (
				<span className="flex shrink-0 gap-2 text-caption tabular-nums text-muted-foreground">
					{counts.passed !== undefined ? <span>{t("testRuns.passedCount", { n: counts.passed })}</span> : null}
					{counts.failed ? <span className="text-destructive">{t("testRuns.failedCount", { n: counts.failed })}</span> : null}
					{counts.total !== undefined ? <span>{t("testRuns.totalCount", { n: counts.total })}</span> : null}
				</span>
			) : null}
			{elapsed ? <span className="shrink-0 text-caption tabular-nums text-muted-foreground">{elapsed}</span> : null}
		</li>
	);
}
