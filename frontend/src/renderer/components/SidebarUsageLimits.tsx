import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { agentAccountProviderHarness, agentAccountProviderNames, useAgentAccounts, type AgentAccountLimitWindow } from "../hooks/useAgentAccounts";
import { useNow } from "../hooks/useNow";
import { agentTone } from "../lib/agent-tone";
import { compactLimits, formatCountdown, usedPercent } from "../lib/usage-limits";
import { cn } from "../lib/utils";
import { AgentAvatar } from "./AgentAvatar";
import { NAV_ROW_HIGHLIGHT_HOST_CLASS, NavRowHighlight } from "./NavRowHighlight";
import { FOOTER_RAIL_BUTTON_CLASS } from "./SidebarUpdate";
import { usedTone } from "./usage/UsageLimits";
import { Pressable } from "./ui/pressable";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

/** Each provider's 5-hour and weekly meters in the sidebar footer. `rail` is the collapsed sidebar's icon-sized form. */
export function SidebarUsageLimits({ rail = false, tabIndex }: { rail?: boolean; tabIndex: number }) {
	const { t, i18n } = useTranslation();
	const navigate = useNavigate();
	const accounts = useAgentAccounts();
	const providers = useMemo(() => compactLimits(accounts.data ?? []), [accounts.data]);
	const now = useNow(30_000);
	if (providers.length === 0) return null;

	const format = new Intl.NumberFormat(i18n.language, { style: "percent", maximumFractionDigits: 0 });
	const read = (window: AgentAccountLimitWindow) => {
		const used = Math.round(usedPercent(window.usedPercent));
		const countdown = formatCountdown(window.resetsAt, now);
		const detail = [t("usage.limits.barLabel", { window: window.label, value: format.format(used / 100) }), countdown ? t("usage.limits.resetsIn", { value: countdown }) : null];
		return { used, percent: format.format(used / 100), detail: detail.filter(Boolean).join(" · ") };
	};

	return (
		<div className={cn("flex flex-col", rail ? "items-center gap-1" : "gap-0.5 pt-2")} data-sidebar-usage-limits={rail ? "rail" : "expanded"}>
			{providers.map(({ provider, session, weekly }) => {
				const harness = agentAccountProviderHarness[provider];
				const name = agentAccountProviderNames[provider];
				const meters = [
					{ key: "session", label: t("usage.limits.sidebarSession"), column: "col-start-1", value: session && read(session) },
					{ key: "weekly", label: t("usage.limits.sidebarWeekly"), column: "col-start-2", value: weekly && read(weekly) },
				].flatMap(({ value, ...meter }) => (value ? [{ ...meter, ...value }] : []));
				const bar = (used: number) => (
					<span className="block h-1 overflow-hidden rounded-full bg-muted">
						<span className={cn("block h-full rounded-full", usedTone(used))} style={{ width: `${used}%`, backgroundColor: usedTone(used) ? undefined : agentTone(harness) }} />
					</span>
				);
				return (
					<Tooltip key={provider}>
						<TooltipTrigger asChild>
							<Pressable
								type="button"
								aria-label={[name, ...meters.map((meter) => meter.detail)].join(", ")}
								className={rail ? FOOTER_RAIL_BUTTON_CLASS : cn(NAV_ROW_HIGHLIGHT_HOST_CLASS, "relative flex w-full items-center rounded-(--radius-control) px-2.5 py-1.5 text-left")}
								data-telemetry-id="sidebar.usage_limits"
								onClick={() => void navigate({ to: "/usage", search: { scope: "local", view: "limits" } })}
								tabIndex={tabIndex}
							>
								<NavRowHighlight />
								{rail ? (
									<span className="relative z-[1] flex w-5 flex-col items-center gap-0.5">
										<AgentAvatar provider={harness} decorative className="size-icon-xs" />
										{meters.map((meter) => <span key={meter.key} className="block w-full">{bar(meter.used)}</span>)}
									</span>
								) : (
									<span className="relative z-[1] flex min-w-0 flex-1 items-center gap-2">
										<AgentAvatar provider={harness} decorative className="size-icon-sm shrink-0" />
										<span className="grid min-w-0 flex-1 grid-cols-2 gap-x-3">
											{meters.map((meter) => (
												<span key={meter.key} className={cn("flex min-w-0 flex-col gap-1", meter.column)}>
													<span className="flex items-baseline justify-between gap-1 text-caption">
														<span className="truncate text-muted-foreground">{meter.label}</span>
														<span className="tabular-nums text-foreground">{meter.percent}</span>
													</span>
													{bar(meter.used)}
												</span>
											))}
										</span>
									</span>
								)}
							</Pressable>
						</TooltipTrigger>
						<TooltipContent side={rail ? "right" : "top"}>
							<span className="block font-medium">{name}</span>
							{meters.map((meter) => <span key={meter.key} className="block tabular-nums">{meter.detail}</span>)}
						</TooltipContent>
					</Tooltip>
				);
			})}
		</div>
	);
}
