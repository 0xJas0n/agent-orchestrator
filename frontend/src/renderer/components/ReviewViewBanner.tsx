import { useTranslation } from "react-i18next";
import { CheckWaves } from "@/components/app-icons";

/** Heads every reviewer surface, so it cannot be mistaken for the session's own view. */
export function ReviewViewBanner() {
	const { t } = useTranslation();
	return (
		<div className="flex shrink-0 items-center gap-2 border-b border-border bg-status-in-review/10 px-3 py-1.5 text-xs font-medium text-foreground" data-testid="review-view-banner">
			<CheckWaves aria-hidden="true" className="size-icon-sm text-status-in-review" />
			{t("terminal.reviewer")}
		</div>
	);
}
