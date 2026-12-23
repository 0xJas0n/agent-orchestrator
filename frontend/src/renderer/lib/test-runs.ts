import type { ConversationActivity, ConversationItem } from "../types/conversation";
import { shellTaskLabel } from "./shell-task-label";

export type TestCounts = { passed?: number; failed?: number; total?: number };
export type TestVerdict = "passed" | "failed" | "finished" | "stopped";

const HEREDOC = /(?<!<)<<-?[ \t]*\\?(["']?)([A-Za-z_]\w*)\1(.*)\n(?:.*\n)*?[ \t]*\2(?=\n|$)/g;
/** The command without what is data or layout: heredoc bodies and line continuations. */
const shellText = (command: string) => command.trim().replace(/\\\n/g, " ").replace(HEREDOC, "$3");

export function isTestCommand(command: string): boolean {
	return shellText(command).split(/&&|\|\||;|\n/).some((step) => shellTaskLabel(step).kind === "tests");
}

// The flags the daemon reads to track a tool call as a background task.
const BACKGROUND_FLAGS = ["run_in_background", "runInBackground", "background", "backgrounded", "isBackground", "fireAndForget", "fire_and_forget", "async"];

// The daemon stores Hermes tool input as `arguments`.
function toolInput(activity: ConversationActivity): Record<string, unknown> | undefined {
	const detail = activity.detail as { input?: Record<string, unknown>; arguments?: Record<string, unknown> } | undefined;
	return detail?.input ?? detail?.arguments;
}

/** A call that only starts a background job: its status and output say nothing about the job. */
export function isBackgroundLaunch(activity: ConversationActivity): boolean {
	const detail = activity.detail as Record<string, unknown> | undefined;
	const input = toolInput(activity);
	if (detail?.background === true || input?.mode === "async" || BACKGROUND_FLAGS.some((flag) => input?.[flag] === true)) return true;
	// A provider can also move a running command to the background, and only its result says so.
	return /^Command [^\n]*background[^\n]*\bID: /.test(String(detail?.output ?? ""));
}

// The input keys the daemon reads a command from.
const COMMAND_KEYS = ["command", "cmd", "CommandLine"];

function commandOf(activity: ConversationActivity): unknown {
	const input = toolInput(activity);
	const key = COMMAND_KEYS.find((name) => typeof input?.[name] === "string" && String(input[name]).trim());
	if (key) return input?.[key];
	const detail = activity.detail as { rawCommand?: string; command?: string } | undefined;
	return detail?.rawCommand ?? detail?.command;
}

/** `pending` also covers a command that has not started because the user is being asked about it. */
export function awaitsApproval(command: ConversationActivity, items: readonly ConversationItem[]): boolean {
	if (command.status !== "pending") return false;
	return items.some((item) => item.kind === "activity" && item.activityKind === "approval" && item.status === "pending" && commandOf(item) === commandOf(command));
}

/** The timeline items the test run strip reads, so that other changes don't re-render it. */
export function isTestRunItem(item: ConversationItem): boolean {
	if (item.kind !== "activity") return false;
	if (item.activityKind === "approval") return item.status === "pending";
	return item.activityKind === "command" && !!item.detail?.command && isTestCommand(item.detail.command);
}

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
const sum = (matches: RegExpMatchArray[], group: number) => matches.reduce((total, match) => total + Number(match[group] ?? 0), 0);
const numberBefore = (line: string, word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(line)?.[1] ?? 0);

/** Runner summary lines: vitest, jest, pytest and cargo. */
function summaryCounts(text: string): TestCounts | null {
	const lines = [
		...(text.match(/^\s*Tests:?\s+\d+ (?:passed|failed|skipped|todo).*$/gm) ?? []),
		...(text.match(/^=+ .*\b(?:passed|failed)\b.* in [\d.]+s.*=+$/gm) ?? []),
		...(text.match(/^test result: .*$/gm) ?? []),
	];
	if (!lines.length) return null;
	const counts = { passed: 0, failed: 0, total: 0 };
	for (const line of lines) {
		const passed = numberBefore(line, "passed");
		const failed = numberBefore(line, "failed");
		counts.passed += passed;
		counts.failed += failed;
		counts.total += Number(/\((\d+)\)\s*$/.exec(line)?.[1] ?? /(\d+) total/.exec(line)?.[1] ?? passed + failed);
	}
	return counts;
}

/**
 * Counts that the output really states, or null. `complete` is false when lines
 * are missing from `output`: per-test lines would then undercount, so only
 * summaries and announced totals are read.
 */
export function parseTestCounts(output: string, complete: boolean): TestCounts | null {
	const text = output.replace(ANSI, "");
	const announced = [...text.matchAll(/^Running (\d+) tests? using/gm)];
	const total = announced.length ? sum(announced, 1) : undefined;

	if (total !== undefined) {
		const done = [...text.matchAll(/^\s+(\d+) (passed|failed)\b/gm)];
		if (done.length) {
			const of = (word: string) => sum(done.filter((match) => match[2] === word), 1);
			return { passed: of("passed"), failed: of("failed"), total };
		}
	}
	const summary = summaryCounts(text);
	if (summary) return summary;
	if (!complete) return total === undefined ? null : { total };

	const playwright = [...text.matchAll(/^\s*([✓✘])\s+\d+ /gm)];
	if (total !== undefined) {
		const failed = playwright.filter((match) => match[1] === "✘").length;
		return { passed: playwright.length - failed, failed, total };
	}
	const files = [...text.matchAll(/^\s*[✓❯×✗]\s+\S.*\((\d+) tests?(?:\s*\|\s*(\d+) failed)?(?:\s*\|\s*(\d+) skipped)?\)/gm)];
	if (files.length) {
		const failed = sum(files, 2);
		return { passed: sum(files, 1) - failed - sum(files, 3), failed };
	}
	const go = [...text.matchAll(/^\s*--- (PASS|FAIL):/gm)];
	if (go.length) {
		const failed = go.filter((match) => match[1] === "FAIL").length;
		// Without -v, go test prints failures only, so a passed count is unknown.
		const verbose = go.length > failed || /^=== RUN/m.test(text);
		return verbose ? { passed: go.length - failed, failed } : { failed };
	}
	return null;
}

export function testVerdict(command: string, state: string, counts: TestCounts | null, exitCode?: number): TestVerdict {
	if (state === "failed" || exitCode || counts?.failed) return "failed";
	if (state !== "completed") return "stopped";
	// A pipe or a later step hides the runner's exit status.
	return counts?.passed || !/[|;\n]|(?<![&>])&(?![&>])/.test(shellText(command)) ? "passed" : "finished";
}
