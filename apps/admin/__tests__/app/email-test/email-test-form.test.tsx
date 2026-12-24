import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { Templates } from "@acme/mail/templates";

import { EmailTestForm } from "~/app/email-test/email-test-form";

// jsdom has no ResizeObserver; Radix's Select and Switch primitives need one.
beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {
        /* no-op */
      }
      unobserve() {
        /* no-op */
      }
      disconnect() {
        /* no-op */
      }
    },
  );
});

const {
  sendTestMock,
  previewMock,
  isPendingMock,
  toastSuccessMock,
  toastErrorMock,
} = vi.hoisted(() => ({
  sendTestMock: vi.fn<(variables: unknown) => Promise<unknown>>(),
  previewMock: vi.fn<(variables: unknown) => Promise<unknown>>(),
  isPendingMock: vi.fn(() => false),
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

// Radix's Select can't be driven in jsdom; a native select stands in for it.
vi.mock("@acme/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string;
    onValueChange: (value: string) => void;
    children: ReactNode;
  }) => (
    <select
      aria-label="Template"
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

vi.mock("@acme/ui/toast", () => ({
  toast: { success: toastSuccessMock, error: toastErrorMock },
}));

interface MutationOptions {
  call: (variables: unknown) => Promise<unknown>;
  onSuccess?: (result: unknown) => unknown;
  onError?: (error: Error) => unknown;
}

// A real mutation runs the onSuccess/onError callbacks given to
// mutationOptions() when it settles; the form's toasts and preview live in
// those callbacks, so the mock runs them too.
vi.mock("~/orpc/react", () => ({
  useMutation: (options: MutationOptions) => ({
    isPending: isPendingMock(),
    mutate: (variables: unknown) => {
      options.call(variables).then(
        (result) => options.onSuccess?.(result),
        (error: Error) => options.onError?.(error),
      );
    },
  }),
  orpc: {
    mail: {
      sendTest: {
        mutationOptions: (opts: Omit<MutationOptions, "call">) => ({
          ...opts,
          call: sendTestMock,
        }),
      },
      preview: {
        mutationOptions: (opts: Omit<MutationOptions, "call">) => ({
          ...opts,
          call: previewMock,
        }),
      },
    },
  },
}));

const mapChangeDefaults = {
  regionName: "Test Region",
  workoutName: "The Murph",
  requestType: "Update",
  submittedBy: "Test User",
  requestsUrl: "",
  noAdminsNotice: false,
  recipientRole: "admin",
  recipientOrg: "Test Region",
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  isPendingMock.mockReturnValue(false);
});

function enterRecipient(address: string) {
  fireEvent.change(screen.getByLabelText("Send To"), {
    target: { value: address },
  });
}

describe("EmailTestForm", () => {
  it("previews the map change request with its default fields", async () => {
    previewMock.mockResolvedValueOnce({ html: "<p>Synthetic preview</p>" });
    render(<EmailTestForm />);
    expect(screen.getByLabelText("Workout Name")).toHaveProperty(
      "value",
      "The Murph",
    );

    fireEvent.click(screen.getByRole("button", { name: "Preview" }));

    const frame = await screen.findByTitle("Email Preview");
    expect(frame.getAttribute("srcdoc")).toBe("<p>Synthetic preview</p>");
    expect(previewMock).toHaveBeenCalledExactlyOnceWith({
      template: Templates.mapChangeRequest,
      data: mapChangeDefaults,
    });
  });

  it("switches to the feedback form's fields and clears the preview", async () => {
    previewMock
      .mockResolvedValueOnce({ html: "<p>Map change</p>" })
      .mockResolvedValueOnce({ html: "<p>Feedback</p>" });
    render(<EmailTestForm />);
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByTitle("Email Preview");

    fireEvent.change(screen.getByLabelText("Template"), {
      target: { value: Templates.feedbackForm },
    });

    expect(screen.queryByTitle("Email Preview")).toBeNull();
    expect(screen.queryByLabelText("Workout Name")).toBeNull();
    const description = screen.getByLabelText("Description");
    expect(description.tagName).toBe("TEXTAREA");
    expect(description).toHaveProperty(
      "value",
      "This is a test description for the feedback form.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() => {
      expect(previewMock).toHaveBeenLastCalledWith({
        template: Templates.feedbackForm,
        data: {
          type: "Bug Report",
          email: "user@example.com",
          subject: "Test Subject",
          description: "This is a test description for the feedback form.",
        },
      });
    });
  });

  it("shows a preview failure as an error toast", async () => {
    previewMock.mockRejectedValueOnce(new Error("Preview unavailable"));
    render(<EmailTestForm />);
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledExactlyOnceWith(
        "Preview unavailable",
      );
    });
    expect(screen.queryByTitle("Email Preview")).toBeNull();
  });

  it("keeps sending disabled until there is a recipient", () => {
    render(<EmailTestForm />);
    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Send Test Email",
    });
    expect(send.disabled).toBe(true);
    enterRecipient("sink@example.com");
    expect(send.disabled).toBe(false);
  });

  it("sends the edited fields and toasts the result", async () => {
    sendTestMock.mockResolvedValueOnce({
      success: true,
      message: "Test email sent to sink@example.com",
    });
    render(<EmailTestForm />);
    enterRecipient("sink@example.com");
    fireEvent.change(screen.getByLabelText("Region Name"), {
      target: { value: "Synthetic Region" },
    });
    fireEvent.click(screen.getByRole("switch"));
    expect(screen.getByText("Yes")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Send Test Email" }));

    await waitFor(() => {
      expect(toastSuccessMock).toHaveBeenCalledExactlyOnceWith(
        "Test email sent to sink@example.com",
      );
    });
    expect(sendTestMock).toHaveBeenCalledExactlyOnceWith({
      template: Templates.mapChangeRequest,
      to: "sink@example.com",
      data: {
        ...mapChangeDefaults,
        regionName: "Synthetic Region",
        noAdminsNotice: true,
      },
    });
  });

  it("toasts a send the server reports as failed", async () => {
    sendTestMock.mockResolvedValueOnce({
      success: false,
      message: "SMTP unavailable",
    });
    render(<EmailTestForm />);
    enterRecipient("sink@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send Test Email" }));
    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledExactlyOnceWith(
        "SMTP unavailable",
      );
    });
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it("toasts a send that throws", async () => {
    sendTestMock.mockRejectedValueOnce(new Error("Network down"));
    render(<EmailTestForm />);
    enterRecipient("sink@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send Test Email" }));
    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledExactlyOnceWith("Network down");
    });
  });

  it("disables both buttons while a request is in flight", () => {
    isPendingMock.mockReturnValue(true);
    render(<EmailTestForm />);
    enterRecipient("sink@example.com");
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Loading..." })
        .disabled,
    ).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Sending..." })
        .disabled,
    ).toBe(true);
  });

  it("does not send to an invalid address", async () => {
    render(<EmailTestForm />);
    enterRecipient("not-an-address");
    // Submit the form directly: the browser's own check on the email input
    // would stop a button click before the form's validation runs.
    const form = screen.getByLabelText("Send To").closest("form");
    if (!form) throw new Error("form not rendered");
    fireEvent.submit(form);
    expect(
      await screen.findByText("Please enter a valid email address"),
    ).toBeTruthy();
    expect(sendTestMock).not.toHaveBeenCalled();
  });
});
