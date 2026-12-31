/** Grid titles follow changes to the active listener's favorites without reloading a row. */
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { TuneStackedList } from "@/components/grids/TuneStackedList";
import { ReferenceContext } from "@/components/references/ReferenceContext";
import type { FavoriteReference } from "@/lib/db/queries/references";

afterEach(cleanup);

const recording: FavoriteReference = {
  id: "recording",
  tuneRef: "tune",
  title: "First take",
  refType: "audio",
  url: "byos:google-drive:recording",
};

function renderTitle() {
  const [favorite, select] = createSignal<FavoriteReference>();
  const openReference = vi.fn(async () => {});
  const onRowClick = vi.fn();
  const onRowDoubleClick = vi.fn();
  render(() => (
    <ReferenceContext.Provider
      value={{
        favoriteFor: (id) => (id === "tune" ? favorite() : undefined),
        refreshFavorites: vi.fn(),
        audioSaveState: () => undefined,
        openReference,
      }}
    >
      <TuneStackedList
        data={[
          {
            id: "queue-entry",
            tune_id: "tune",
            title: "The Reel",
            primary_origin: "irishtune.info",
            id_foreign: "28",
          },
        ]}
        tablePurpose="scheduled"
        columnVisibility={{ goal: false }}
        onRowClick={onRowClick}
        onRowDoubleClick={onRowDoubleClick}
      />
    </ReferenceContext.Provider>
  ));
  return { select, openReference, onRowClick, onRowDoubleClick };
}

it("opens the replacement recording from a scheduled title without activating or editing the row", () => {
  const { select, openReference, onRowClick, onRowDoubleClick } = renderTitle();
  select(recording);
  const button = screen.getByRole("button", {
    name: "Open audio player for The Reel",
  });
  const next = {
    ...recording,
    id: "new",
    title: "Second take",
    url: "https://example.org/second.wav",
  };
  select(next);
  fireEvent.click(button);
  fireEvent.dblClick(button);
  expect(openReference).toHaveBeenCalledWith(next, button);
  expect(onRowClick).not.toHaveBeenCalled();
  expect(onRowDoubleClick).not.toHaveBeenCalled();
});

it("uses normal web links and restores the origin link when the favorite is cleared", () => {
  const { select } = renderTitle();
  const href = () =>
    screen.getByRole("link", { name: "The Reel" }).getAttribute("href");
  select({
    ...recording,
    refType: "website",
    url: "https://example.org/notes",
  });
  expect(href()).toBe("https://example.org/notes");
  select(undefined);
  expect(href()).toBe("https://www.irishtune.info/tune/28/");
});
