import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "../ui/tooltip";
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
});
