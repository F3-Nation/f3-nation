import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { LoadingModal } from "~/app/_components/modal/loading-modal";

afterEach(cleanup);

describe("LoadingModal", () => {
  it("sizes itself to the spinner", () => {
    render(<LoadingModal />);
    const classes = [
      ...screen.getByRole("dialog", { name: "Loading" }).classList,
    ];
    // The dialog's column has a zero minimum, so min-content collapses it.
    expect(classes).toEqual(expect.arrayContaining(["w-fit", "md:w-fit"]));
    expect(classes).not.toContain("w-full");
    expect(classes).not.toContain("md:w-full");
  });
});
