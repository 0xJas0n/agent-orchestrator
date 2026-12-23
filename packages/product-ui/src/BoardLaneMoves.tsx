import { Component, createRef, type ReactNode } from "react";
import type { KanbanColumnView } from "./session-presentation";
import type { KanbanColumn } from "./session-models";

// Longer than the UI scale on purpose: the eye has to follow a card across the
// board (DESIGN.md §10).
const FLIGHT_MS = 450;
const HIGHLIGHT_MS = 2000;
// EASE_IN_OUT in the desktop's lib/motion.ts.
const EASE = "cubic-bezier(0.77, 0, 0.175, 1)";

export type LaneMovableSession = { id: string; lane: KanbanColumn; settled: boolean };

type Props = {
	children: ReactNode;
	className: string;
	columns: KanbanColumnView[];
	sessions: LaneMovableSession[];
};

type Move = { id: string; from: DOMRect; ghost: HTMLElement; lane: KanbanColumn };

/**
 * Shows a card changing lanes. A move is a card that was on screen in one lane
 * and is about to render in another, so first load, a new board scope (the
 * grid is keyed by it), search and reordering never qualify.
 */
export class BoardLaneMoves extends Component<Props> {
	private readonly root = createRef<HTMLDivElement>();
	private readonly layers = new Set<HTMLElement>();

	override getSnapshotBeforeUpdate(previous: Props): Move[] {
		const root = this.root.current;
		if (!root || typeof root.animate !== "function") return [];
		const before = new Map(previous.sessions.map((session) => [session.id, session]));
		return this.props.sessions.flatMap((session) => {
			const last = before.get(session.id);
			// An unsettled placement is provisional: correcting it is not a move.
			if (!last?.settled || !session.settled || last.lane === session.lane) return [];
			const card = findCard(root, session.id);
			if (!card) return [];
			const from = clampTo(card.getBoundingClientRect(), laneBody(card));
			return [{ id: session.id, lane: session.lane, from, ghost: makeGhost(card) }];
		});
	}

	override componentDidUpdate(_props: Props, _state: unknown, moves?: Move[]) {
		const root = this.root.current;
		if (!root || !moves?.length) return;
		const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
		const view = root.getBoundingClientRect();
		const layer = this.addLayer(view);
		const cues = new Set<KanbanColumn>();
		let pending = 0;
		const done = () => {
			if (--pending === 0) this.removeLayer(layer);
		};
		const run = (element: Element, frames: Keyframe[], options: KeyframeAnimationOptions, after?: () => void) => {
			pending++;
			element.animate(frames, options).onfinish = () => {
				after?.();
				done();
			};
		};

		for (const { id, lane, from, ghost } of moves) {
			const card = findCard(root, id);
			const section = root.querySelector<HTMLElement>(`[data-column="${lane}"]`);
			const color = this.props.columns.find((column) => column.column === lane)?.dot;
			if (!card || !section || !color) continue;
			const delay = reduceMotion ? 0 : FLIGHT_MS;

			if (!reduceMotion) {
				const to = clampTo(card.getBoundingClientRect(), laneBody(card));
				Object.assign(ghost.style, {
					left: `${from.left - view.left}px`,
					top: `${from.top - view.top}px`,
					width: `${from.width}px`,
				});
				layer.append(ghost);
				const shift = `translate(${to.left - from.left}px, ${to.top - from.top}px)`;
				run(ghost, [{ transform: "none" }, { transform: shift }], { duration: FLIGHT_MS, easing: EASE }, () => ghost.remove());
				card.animate([{ opacity: 0 }, { opacity: 0 }], { duration: FLIGHT_MS });
			}

			const tint = `color-mix(in srgb, ${color} 22%, transparent)`;
			const ring = { outline: `2px solid ${color}`, boxShadow: `inset 0 0 0 100vmax ${tint}` };
			run(card, [ring, { ...ring, offset: 0.5 }, { outline: "2px solid transparent", boxShadow: "inset 0 0 0 100vmax transparent" }], { duration: HIGHLIGHT_MS, delay });

			const header = section.querySelector("[data-lane-header]");
			if (header) run(header, [{ backgroundColor: tint }, { backgroundColor: tint, offset: 0.5 }, { backgroundColor: "transparent" }], { duration: HIGHLIGHT_MS, delay });
			const count = section.querySelector("[data-lane-count]");
			if (count && !reduceMotion) run(count, [{ color, scale: "1" }, { color, scale: "1.6", offset: 0.15 }, { color, scale: "1", offset: 0.4 }, { color, offset: 0.7 }, {}], { duration: HIGHLIGHT_MS, delay });

			const rect = section.getBoundingClientRect();
			const center = rect.left + rect.width / 2;
			const side = center > view.right ? "right" : center < view.left ? "left" : null;
			if (side && !cues.has(lane)) {
				cues.add(lane);
				const cue = makeCue(section, color, side, cues.size - 1);
				layer.append(cue);
				run(cue, [{ opacity: 1 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], { duration: HIGHLIGHT_MS + delay, fill: "forwards" });
			}
		}
		if (pending === 0) this.removeLayer(layer);
	}

	override componentWillUnmount() {
		for (const layer of this.layers) this.removeLayer(layer);
	}

	private addLayer(view: DOMRect) {
		const layer = document.createElement("div");
		layer.className = "pointer-events-none fixed z-20 overflow-hidden";
		layer.setAttribute("aria-hidden", "true");
		layer.dataset.laneMoveLayer = "";
		Object.assign(layer.style, {
			left: `${view.left}px`,
			top: `${view.top}px`,
			width: `${view.width}px`,
			height: `${view.height}px`,
		});
		document.body.append(layer);
		this.layers.add(layer);
		return layer;
	}

	private removeLayer(layer: HTMLElement) {
		layer.remove();
		this.layers.delete(layer);
	}

	override render() {
		return (
			<div className={this.props.className} data-testid="board-horizontal-scroll" ref={this.root}>
				{this.props.children}
			</div>
		);
	}
}

function findCard(root: HTMLElement, id: string) {
	return root.querySelector<HTMLElement>(`[data-testid="board-session-card"][data-session-id="${CSS.escape(id)}"]`);
}

function laneBody(card: HTMLElement) {
	return card.closest("[data-lane-body]")?.getBoundingClientRect();
}

// A card scrolled out of its lane starts or lands at the lane's edge.
function clampTo(rect: DOMRect, body: DOMRect | undefined) {
	if (!body) return rect;
	const top = Math.max(body.top, Math.min(rect.top, body.bottom - rect.height));
	return new DOMRect(rect.left, top, rect.width, rect.height);
}

function makeGhost(card: HTMLElement) {
	const ghost = card.cloneNode(true) as HTMLElement;
	for (const node of [ghost, ...ghost.querySelectorAll("*")]) {
		for (const name of ["data-testid", "data-session-id", "data-telemetry-id", "id"]) node.removeAttribute(name);
	}
	ghost.style.position = "absolute";
	// The card surface is translucent and would print its text over the cards it crosses.
	ghost.style.backgroundColor = "var(--popover)";
	return ghost;
}

/** Names a destination lane scrolled out of view, at the edge it lies beyond. */
function makeCue(section: HTMLElement, color: string, side: "left" | "right", index: number) {
	const cue = document.createElement("div");
	cue.className = "absolute flex items-center gap-2 rounded-full border border-border bg-popover px-3 py-1.5 text-xs font-medium text-foreground";
	cue.dataset.laneCue = side;
	cue.style[side] = "8px";
	cue.style.top = `${56 + index * 36}px`;
	const dot = document.createElement("span");
	dot.className = "size-[var(--size-swatch)] rounded-full";
	dot.style.backgroundColor = color;
	const label = section.querySelector("[data-lane-label]")?.textContent ?? "";
	cue.append(dot, side === "left" ? `← ${label}` : `${label} →`);
	return cue;
}
