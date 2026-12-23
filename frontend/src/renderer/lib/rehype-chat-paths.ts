import type { Element, ElementContent, Root } from "hast";
import { findPlainReferences } from "./session-links";

const NO_SESSIONS = new Map<string, string>();
const SKIPPED = new Set(["a", "code", "pre", "svg"]);

/** Split prose around its path-like words; a single segment without `path` means none. */
export function splitChatPaths(text: string): { text: string; path?: string }[] {
	const segments: { text: string; path?: string }[] = [];
	let cursor = 0;
	for (const { start, end } of findPlainReferences(text, NO_SESSIONS)) {
		const path = text.slice(start, end);
		if (!path.includes("/")) continue;
		if (start > cursor) segments.push({ text: text.slice(cursor, start) });
		segments.push({ text: path, path });
		cursor = end;
	}
	if (cursor < text.length) segments.push({ text: text.slice(cursor) });
	return segments;
}

/** Wrap path-like words of prose in `span[data-chat-path]`; run it after the excerpt-source plugin. */
export function rehypeChatPaths() {
	return (tree: Root) => {
		function walk(parent: Root | Element) {
			parent.children = parent.children.flatMap((child): ElementContent[] => {
				if (child.type === "element") {
					if (!SKIPPED.has(child.tagName)) walk(child);
					return [child];
				}
				if (child.type !== "text") return [child as ElementContent];
				const segments = splitChatPaths(child.value);
				if (!segments.some((segment) => segment.path)) return [child];
				return segments.map(({ text, path }): ElementContent => path
					? { type: "element", tagName: "span", properties: { "data-chat-path": path }, children: [{ type: "text", value: text }] }
					: { type: "text", value: text });
			});
		}
		walk(tree);
	};
}
