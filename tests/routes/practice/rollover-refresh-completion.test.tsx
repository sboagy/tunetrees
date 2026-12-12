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
