import {
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	type HTMLAttributes,
	type ReactNode,
	type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "@/components/app-icons";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { CopyButton } from "./CopyButton";

const CLIPPABLE = ".truncate, [class*='line-clamp-']";

function clippedText(root: HTMLElement): string {
	const nodes = [...root.querySelectorAll<HTMLElement>(CLIPPABLE)];
	if (root.matches(CLIPPABLE)) nodes.unshift(root);
	const texts = nodes
		.filter(
			(node) =>
				node.scrollWidth > node.clientWidth ||
				(node.className.includes("line-clamp-") && node.scrollHeight > node.clientHeight + 1) ||
				node.dataset.fullText?.includes("\n"),
		)
		.map((node) => node.closest<HTMLElement>("[data-full-text]")?.dataset.fullText || node.textContent || "");
	return [...new Set(texts)].join("\n");
}

function useClippedText(ref: RefObject<HTMLElement | null>, measuring = true): string {
	const [text, setText] = useState("");
	const measure = useRef(() => {});
	measure.current = () => {
		if (measuring && ref.current) setText(clippedText(ref.current));
	};
	useLayoutEffect(() => measure.current());
	useEffect(() => {
		if (typeof ResizeObserver === "undefined" || !ref.current) return;
		const observer = new ResizeObserver(() => measure.current());
		observer.observe(ref.current);
		return () => observer.disconnect();
	}, [ref]);
	return text;
}

function FullText({ text, className }: { text: string; className?: string }) {
	const { t } = useTranslation();
	return (
		<div data-full-text-block="" className={cn("my-1 flex w-full min-w-0 items-start gap-1 rounded-md bg-surface px-2 py-1", className)}>
			<pre data-no-swipe-nav="" className="m-0 max-h-64 min-w-0 flex-1 cursor-text select-text overflow-y-auto whitespace-pre-wrap wrap-anywhere font-mono text-xs leading-normal text-muted-foreground">
				{text}
			</pre>
			<CopyButton compact size="icon-xs" text={text} label={t("chat.fullText.copy")} copiedLabel={t("chat.fullText.copied")} />
		</div>
	);
}

export function ExpandableText({
	as: Tag = "span",
	clamp = "truncate",
	text,
	className,
	children,
	title,
	...props
}: HTMLAttributes<HTMLElement> & {
	as?: "span" | "p" | "pre" | "div" | "code";
	clamp?: string;
	/** The whole value, where the children show less than it. */
	text?: string;
}) {
	const { t } = useTranslation();
	const ref = useRef<HTMLElement>(null);
	const [expanded, setExpanded] = useState(false);
	const clipped = useClippedText(ref, !expanded);
	const toggleable = expanded || clipped !== "";
	const Element = Tag as "span";
	return (
		<Element
			{...props}
			ref={ref}
			data-full-text={text}
			title={expanded ? undefined : (title ?? (toggleable ? t("chat.fullText.show") : undefined))}
			className={cn(
				"min-w-0",
				className,
				expanded ? "max-h-64 select-text overflow-y-auto whitespace-pre-wrap wrap-anywhere [&_.truncate]:whitespace-pre-wrap" : clamp,
				toggleable && "relative z-1 rounded-xs outline-none focus-visible:ring-1 focus-visible:ring-ring",
			)}
			{...(toggleable && {
				role: "button",
				tabIndex: 0,
				"aria-expanded": expanded,
				onClick: (event) => {
					if ((event.target as Element).closest("a") || window.getSelection()?.toString()) return;
					event.stopPropagation();
					setExpanded(!expanded);
				},
				onKeyDown: (event) => {
					if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
					event.preventDefault();
					event.stopPropagation();
					setExpanded(!expanded);
				},
			})}
		>
			{children}
		</Element>
	);
}

/** For a disclosure row, whose button cannot hold a second one: opening the row also shows what it cuts off. */
export function useRowPeek({ hasBody, open, onToggle }: { hasBody: boolean; open: boolean; onToggle: () => void }) {
	const ref = useRef<HTMLButtonElement>(null);
	const clipped = useClippedText(ref);
	const [peeking, setPeeking] = useState(false);
	const openable = hasBody || clipped !== "";
	const expanded = hasBody ? open : openable && peeking;
	return {
		row: {
			ref,
			onClick: () => (hasBody ? onToggle() : setPeeking(!peeking)),
			disabled: !openable,
			"aria-expanded": openable ? expanded : undefined,
		},
		openable,
		expanded,
		fullText: expanded && clipped ? <FullText text={clipped} /> : null,
	};
}

/** For a row whose click already does something else, such as opening a file. */
export function ClippedPeek({ children, className }: { children: ReactNode; className?: string }) {
	const { t } = useTranslation();
	const ref = useRef<HTMLDivElement>(null);
	const clipped = useClippedText(ref);
	const [open, setOpen] = useState(false);
	return (
		<div className={cn("flex min-w-0 max-w-full flex-col", className)}>
			<div className="flex min-w-0 items-center gap-1">
				<div ref={ref} className="min-w-0 flex-1">
					{children}
				</div>
				{clipped ? (
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						className="relative z-10"
						aria-expanded={open}
						aria-label={open ? t("chat.fullText.hide") : t("chat.fullText.show")}
						onClick={() => setOpen(!open)}
					>
						<ChevronDown aria-hidden="true" className={cn("size-icon-xs", open && "rotate-180")} />
					</Button>
				) : null}
			</div>
			{open && clipped ? <FullText text={clipped} /> : null}
		</div>
	);
}
