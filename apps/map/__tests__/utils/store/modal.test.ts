import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeModal, ModalType, openModal } from "~/utils/store/modal";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  document.body.style.pointerEvents = "";
});

describe("modal store", () => {
  beforeEach(() => {
    closeModal(undefined, "all");
  });

  it("restores page clicks after closing a modal", () => {
    vi.runOnlyPendingTimers();
    openModal(ModalType.SETTINGS);
    document.body.style.pointerEvents = "none";

    closeModal();

    expect(document.body.style.pointerEvents).toBe("none");
    vi.runOnlyPendingTimers();
    expect(document.body.style.pointerEvents).toBe("auto");
  });

  it("skips restoring page clicks when the document is gone before the delay ends", () => {
    openModal(ModalType.SETTINGS);
    closeModal();

    vi.stubGlobal("document", undefined);
    try {
      expect(() => vi.runOnlyPendingTimers()).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
