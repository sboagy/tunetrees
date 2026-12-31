import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal, Show } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import {
  MobileControlBarProvider,
  useMobileControlBar,
} from "@/components/layout/MobileControlBarContext";
import type { AddTunesDialogProps } from "@/components/practice/AddTunesDialog";
import { PracticeControlBanner } from "@/components/practice/PracticeControlBanner";
import { createQueueWindow } from "@/lib/utils/practice-day";

const layout = vi.hoisted(() => ({ mobile: false }));
vi.mock("@/lib/hooks/useIsMobile", () => ({
  createIsMobile: () => () => layout.mobile,
}));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ incrementPracticeListStagedChanged: vi.fn() }),
}));
vi.mock("@/components/practice/QueueDateSelector", () => ({
  QueueDateSelector: (props: { isOpen: boolean }) => (
    <Show when={props.isOpen}>
      <div role="dialog" aria-label="Select Practice Queue" />
    </Show>
  ),
}));
vi.mock("@/components/practice/AddTunesDialog", () => ({
  AddTunesDialog: (props: AddTunesDialogProps) => (
    <Show when={props.isOpen}>
      <button type="button" onClick={() => props.onConfirm(2)}>
        Confirm {props.destination?.queueTimeZone}
      </button>
    </Show>
  ),
}));
vi.mock("@/components/tune-sets/TuneSetFilterDialog", () => ({
  TuneSetFilterDialog: () => null,
}));

afterEach(cleanup);

function MobileToolbar() {
  const { mobileContent } = useMobileControlBar();
  return <>{mobileContent()}</>;
}

it.each([false, true])(
  "opens the picker without starting a queue (mobile=%s)",
  (mobile) => {
    layout.mobile = mobile;
    const prepare = vi.fn();
    render(() => (
      <MobileControlBarProvider>
        <PracticeControlBanner prepareStart={prepare} />
        <MobileToolbar />
      </MobileControlBarProvider>
    ));
    fireEvent.click(screen.getByTestId("practice-queue-picker"));
    expect(
      screen.getByRole("dialog", { name: "Select Practice Queue" })
    ).toBeTruthy();
    expect(prepare).not.toHaveBeenCalled();
  }
);

it("requires a new Add More confirmation when sync changes the default for the open date", () => {
  layout.mobile = false;
  const make = (zone: string) => ({
    ...createQueueWindow("2026-01-13", zone, new Date("2026-01-13T00:00:00Z")),
    rowCount: 1,
    conflictingMetadata: false,
    hasIncompleteRows: true,
  });
  const [target, setTarget] = createSignal(make("Australia/Sydney"));
  const add = vi.fn();
  render(() => (
    <MobileControlBarProvider>
      <PracticeControlBanner destination={target()} onAddTunes={add} />
    </MobileControlBarProvider>
  ));
  const open = () =>
    fireEvent.click(screen.getByRole("button", { name: "Add More" }));
  open();
  setTarget(make("Pacific/Auckland"));
  fireEvent.click(
    screen.getByRole("button", { name: "Confirm Australia/Sydney" })
  );
  expect(add).not.toHaveBeenCalled();
  open();
  setTarget({ ...target(), rowCount: 2 });
  fireEvent.click(
    screen.getByRole("button", { name: "Confirm Pacific/Auckland" })
  );
  expect(add).toHaveBeenCalledOnce();
  expect(add).toHaveBeenCalledWith(
    2,
    expect.objectContaining({ queueTimeZone: "Pacific/Auckland", rowCount: 1 })
  );
});

it("distinguishes same-date, same-zone queues by creation time and then exact start", () => {
  layout.mobile = false;
  const first = {
    ...createQueueWindow(
      "2026-01-13",
      "America/New_York",
      new Date("2026-01-13T13:00:00Z")
    ),
    rowCount: 1,
    hasIncompleteRows: true,
    conflictingMetadata: false,
  };
  const second = {
    ...first,
    windowStartUtc: "2026-01-13T06:00:00",
    createdAt: "2026-01-13T16:00:00Z",
  };
  const [selected, select] = createSignal(first);
  const [other, setOther] = createSignal(second);
  render(() => (
    <MobileControlBarProvider>
      <PracticeControlBanner
        selectedWindow={selected()}
        recentWindows={[first, other()]}
      />
    </MobileControlBarProvider>
  ));
  const button = screen.getByTestId("practice-queue-picker");
  const initial = button.textContent;
  select(second);
  expect(button.textContent).not.toBe(initial);
  expect(button.getAttribute("aria-label")).toBe(
    `Select ${button.textContent}`
  );
  setOther({ ...second, createdAt: first.createdAt });
  select(other());
  expect(button.textContent).toContain("2026-01-13T06:00:00.000000Z");
  select(first);
  expect(button.textContent).toContain("2026-01-13T05:00:00.000000Z");
});
