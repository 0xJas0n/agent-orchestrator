import type { SetStateAction } from "react";
import { create } from "zustand";
import type { SessionFileTabState } from "../lib/session-file-tabs";
import type { FileOpenOptions, FileViewMode } from "../components/FileContentPane";
import type { TerminalTarget } from "../types/terminal";

export type CenterFileOpenRequest = { path?: string; source?: FileOpenOptions["source"]; annotationRange?: FileOpenOptions["annotationRange"]; previousPath?: string; commitSha?: string; editing: boolean; key: number; line?: number; mode: FileViewMode; scope?: FileOpenOptions["scope"] };

type CenterViewState = {
	terminalTargets: Record<string, TerminalTarget>;
	reviewerChatIds: Record<string, string | null>;
	fileTabs: Record<string, SessionFileTabState>;
	fileRequests: Record<string, Record<string, CenterFileOpenRequest>>;
	/** Cloud reviewers already brought forward once, keyed by session and handle. */
	openedCloudReviewers: Record<string, true>;
};

/** What each session has in front in its center pane. SessionView unmounts off its route, so it cannot own this. */
export const useCenterViewStore = create<CenterViewState>(() => ({
	terminalTargets: {},
	reviewerChatIds: {},
	fileTabs: {},
	fileRequests: {},
	openedCloudReviewers: {},
}));

const apply = <T>(next: SetStateAction<T>, current: T) => (typeof next === "function" ? (next as (value: T) => T)(current) : next);

export function setCenterViewEntry<K extends "terminalTargets" | "reviewerChatIds">(
	field: K,
	sessionKey: string,
	next: SetStateAction<CenterViewState[K][string]>,
	fallback: CenterViewState[K][string],
): void {
	useCenterViewStore.setState((state) => {
		const current = (state[field][sessionKey] ?? fallback) as CenterViewState[K][string];
		const value = apply(next, current);
		return value === current ? state : { [field]: { ...state[field], [sessionKey]: value } };
	});
}

export const setFileTabsBySession = (next: SetStateAction<CenterViewState["fileTabs"]>) =>
	useCenterViewStore.setState((state) => ({ fileTabs: apply(next, state.fileTabs) }));

export const setCenterFileRequestsBySession = (next: SetStateAction<CenterViewState["fileRequests"]>) =>
	useCenterViewStore.setState((state) => ({ fileRequests: apply(next, state.fileRequests) }));
