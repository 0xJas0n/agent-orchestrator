import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "../ui/tooltip";
import { OriginMessage } from "./ChatTimelineItems";
import { ExpandableText, useRowPeek } from "./ExpandableText";

function widths(scrollWidth: number) {
	Object.defineProperty(HTMLElement.prototype, "scrollWidth", { configurable: true, get: () => scrollWidth });
}

function Row() {
	const peek = useRowPeek({ hasBody: false, open: false, onToggle: () => {} });
	return (
		<>
			<button type="button" {...peek.row}>
				<span className="truncate">npm run a-very-long-command</span>
			</button>
			{peek.fullText}
		</>
	);
}

describe("ExpandableText", () => {
	afterEach(() => {
		Reflect.deleteProperty(HTMLElement.prototype, "scrollWidth");
	});

	it("offers nothing when the text fits", () => {
		render(<ExpandableText>short</ExpandableText>);
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
	});

	it("expands and collapses clipped text by click and keyboard", async () => {
		widths(900);
		render(<ExpandableText>a long command</ExpandableText>);
		const text = screen.getByRole("button", { name: "a long command" });
		expect(text).toHaveAttribute("aria-expanded", "false");
		await userEvent.click(text);
		expect(text).toHaveAttribute("aria-expanded", "true");
		expect(text).not.toHaveClass("truncate");
		await userEvent.keyboard("{Enter}");
		expect(text).toHaveAttribute("aria-expanded", "false");
		expect(text).toHaveClass("truncate");
	});

	it("opens a row without details onto its clipped text", async () => {
		widths(900);
		const { container } = render(<Row />, { wrapper: TooltipProvider });
		const row = screen.getByRole("button", { name: "npm run a-very-long-command" });
		await userEvent.click(row);
		expect(container.querySelector("[data-full-text-block] pre")).toHaveTextContent("npm run a-very-long-command");
		await userEvent.click(row);
		expect(container.querySelector("[data-full-text-block]")).not.toBeInTheDocument();
	});

	it("leaves a clipped row label to the row and offers the text separately", () => {
		widths(900);
		const message = { kind: "message", id: "m1", sequence: 1, revision: 0, role: "user", origin: "automation", text: "body", streaming: false, createdAt: "2026-12-23T12:00:00Z" } as const;
		render(<OriginMessage message={message} />);
		const [row, ...others] = screen.getAllByRole("button");
		expect(row).toHaveAttribute("aria-expanded", "false");
		expect(others).toHaveLength(1);
		expect(others[0]).toHaveAccessibleName("Show full text");
	});
});
