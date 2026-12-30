/** A sync refresh can arrive immediately after the audio dialog returns focus. */
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { expect, it, vi } from "vitest";
import { ReferenceList } from "../../../src/components/references/ReferenceList";

it("keeps the focused audio button and opens the latest row after sync", () => {
  const original = {
    id: "recording",
    url: "https://example.org/old.wav",
    refType: "audio",
    tuneRef: "tune",
    userRef: "owner",
    comment: null,
    title: "Recording",
    public: 0,
    favorite: 0,
    deleted: 0,
    syncVersion: 1,
    lastModifiedAt: "2026-12-29T00:00:00.000Z",
    deviceId: "test",
    displayOrder: 0,
  };
  const [rows, setRows] = createSignal([original]);
  const open = vi.fn();
  render(() => <ReferenceList references={rows()} onOpenReference={open} />);
  const button = screen.getByTestId("reference-link-recording");
  button.focus();
  const updated = {
    ...original,
    title: "Updated",
    url: "https://example.org/new.wav",
  };
  setRows([updated]);
  expect(document.activeElement).toBe(button);
  expect(button.textContent).toBe(updated.title);
  fireEvent.click(button);
  expect(open).toHaveBeenCalledWith(updated, button);
});
