import { useTranslation } from "react-i18next";
import { boardLane, getKanbanColumnView } from "../lib/session-presentation";
import { cn } from "../lib/utils";
import type { WorkspaceSession } from "../types/workspace";

export function SessionLaneBadge({ session }: { session: WorkspaceSession }) {
	const { t } = useTranslation();
	const lane = getKanbanColumnView(boardLane(session), t);
	const description = t("session.boardLane", { lane: lane.label });
	return (
		<span
			title={description}
			className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap px-2"
			data-testid="session-lane-badge"
		>
			<span aria-hidden="true" className={cn("size-[var(--size-swatch)] rounded-full", lane.dotClassName)} />
			<span aria-hidden="true" className={cn("text-xs font-medium", lane.titleClassName)}>{lane.label}</span>
			<span className="sr-only">{description}</span>
		</span>
	);
}
