import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";

import { biggerPhoto, Face } from "@/components/breakdown/face";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SLACK = "https://avatars.slack-edge.com/2025-03-31/1_ab_72.jpg";
const img = () => document.querySelector("img");

describe("biggerPhoto", () => {
  it("asks a host that sizes by address for a bigger picture", () => {
    expect(biggerPhoto(SLACK, 512)).toBe(
      "https://avatars.slack-edge.com/2025-03-31/1_ab_512.jpg",
    );
    expect(
      biggerPhoto("https://secure.gravatar.com/avatar/ab.jpg?s=48&d=mm", 192),
    ).toBe("https://secure.gravatar.com/avatar/ab.jpg?s=192&d=mm");
  });

  it("leaves any other address alone", () => {
    expect(biggerPhoto("https://example.test/me_72.jpg", 512)).toBe(
      "https://example.test/me_72.jpg",
    );
    expect(
      biggerPhoto("https://avatars.slack-edge.com/1_original.png", 512),
    ).toBe("https://avatars.slack-edge.com/1_original.png");
  });
});

describe("Face", () => {
  it("shows his photo as given", () => {
    render(<Face person={{ displayName: "Hammer", photoUrl: SLACK }} />);

    expect(img()?.getAttribute("src")).toBe(SLACK);
    expect(img()?.getAttribute("alt")).toBe("");
    expect(img()?.getAttribute("referrerpolicy")).toBe("no-referrer");
  });

  it("draws his initial on a tint of his own when he has no photo", () => {
    const { container, rerender } = render(
      <Face
        person={{ displayName: " hammer", photoUrl: null }}
        className="mine"
      />,
    );

    expect(img()).toBeNull();
    expect(container.querySelector("text")?.textContent).toBe("h");
    expect(container.querySelector(".bb-face.mine")).not.toBeNull();
    const tint = container.querySelector("circle")?.getAttribute("fill");

    rerender(<Face person={{ displayName: "Chisel", photoUrl: null }} />);
    expect(container.querySelector("circle")?.getAttribute("fill")).not.toBe(
      tint,
    );
  });

  it("draws a question mark for no one", () => {
    const { container } = render(<Face person={null} />);

    expect(container.querySelector("text")?.textContent).toBe("?");
  });

  it("falls back to his initial when the photo will not load", () => {
    const { container } = render(
      <Face person={{ displayName: "Hammer", photoUrl: SLACK }} />,
    );

    fireEvent.error(img()!);

    expect(img()).toBeNull();
    expect(container.querySelector("text")?.textContent).toBe("H");
  });

  it("falls back when the photo had already failed before it could be told", () => {
    // sent with the page and broken before React attached `onError`:
    // loading is over, and there is no picture
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(
      true,
    );
    const { container } = render(
      <Face person={{ displayName: "Hammer", photoUrl: SLACK }} large={512} />,
    );

    // the large copy, then the photo as given, each found broken in turn
    expect(img()).toBeNull();
    expect(container.querySelector("text")?.textContent).toBe("H");
  });

  it("keeps a photo that is still loading, or has loaded", () => {
    render(<Face person={{ displayName: "Hammer", photoUrl: SLACK }} />);
    expect(img()?.getAttribute("src")).toBe(SLACK);
    cleanup();

    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(
      true,
    );
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(
      72,
    );
    render(<Face person={{ displayName: "Hammer", photoUrl: SLACK }} />);
    expect(img()?.getAttribute("src")).toBe(SLACK);
  });

  it("asks for a large copy, then the photo as given, then his initial", () => {
    const { container } = render(
      <Face person={{ displayName: "Hammer", photoUrl: SLACK }} large={512} />,
    );
    expect(img()?.getAttribute("src")).toBe(
      "https://avatars.slack-edge.com/2025-03-31/1_ab_512.jpg",
    );

    fireEvent.error(img()!);
    expect(img()?.getAttribute("src")).toBe(SLACK);

    fireEvent.error(img()!);
    expect(img()).toBeNull();
    expect(container.querySelector("text")?.textContent).toBe("H");
  });

  it("asks once when there is no larger copy to be had", () => {
    render(
      <Face
        person={{
          displayName: "Hammer",
          photoUrl: "https://example.test/a.png",
        }}
        large={192}
      />,
    );
    expect(img()?.getAttribute("src")).toBe("https://example.test/a.png");

    fireEvent.error(img()!);
    expect(img()).toBeNull();
  });
});
