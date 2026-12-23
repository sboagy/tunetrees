/** Validate the combined workload and selected instruments at the queue picker boundary. */
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { QueueDateSelector } from "@/components/practice/QueueDateSelector";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("uses the saved limit and passes a changed positive whole number for a combined queue", () => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const instruments = [
    { repertoireId: "f", label: "Irish Flute" },
    { repertoireId: "b", label: "Irish Tenor Banjo" },
  ];
  const prepareStart = vi.fn(() => ({
    ratings: 0,
    unrated: 0,
    proceed: vi.fn(),
  }));
  render(() => (
    <QueueDateSelector
      isOpen
      recentWindows={[]}
      hasMoreRecentQueues={false}
      onSelectDate={vi.fn()}
      onReset={vi.fn()}
      onClose={vi.fn()}
      instruments={instruments}
      currentRepertoire="f"
      combinedLimit={12}
      prepareStart={prepareStart}
    />
  ));
  expect(screen.queryByLabelText("Tunes to practice")).toBeNull();
  fireEvent.click(screen.getByLabelText("Irish Tenor Banjo"));
  const limit = screen.getByLabelText("Tunes to practice") as HTMLInputElement;
  expect(limit.value).toBe("12");
  const start = screen.getByRole("button", { name: "Start New Queue" });
  fireEvent.input(limit, { target: { value: "0" } });
  expect(start.hasAttribute("disabled")).toBe(true);
  fireEvent.input(limit, { target: { value: "7" } });
  fireEvent.click(start);
  expect(prepareStart).toHaveBeenCalledWith(instruments, 7);
});
