/**
 * Rhythm Dialog Component
 *
 * Mounts <RhythmPlayer /> inside a top-aligned, resizable dialog with overlay backdrop.
 * Triggered by clicking a "type" badge in any tune grid or stacked list.
 *
 * On close, the dialog stops playback so audio doesn't continue in the
 * background.
 *
 * @module components/rhythm/RhythmDialog
 */

import { Dialog as DialogPrimitive } from "@kobalte/core/dialog";
import { type Component, Show } from "solid-js";
import { RhythmPlayer } from "./RhythmPlayer";

export interface RhythmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tuneTypeName: string | null;
  tuneId: string | null;
  structure?: string | null;
  genreId?: string | null;
  genreName?: string | null;
}

/**
 * Rhythm Dialog
 *
 * Wraps RhythmPlayer in a Kobalte-powered dialog with overlay and close
 * button.  Closes cleanly (stopping playback) when the user clicks the
 * close button or presses Escape.
 */
export const RhythmDialog: Component<RhythmDialogProps> = (props) => {
  let contentRef: HTMLDivElement | undefined;
  let invoker: HTMLElement | undefined;

  const handleOpenChange = (isOpen: boolean) => {
    props.onOpenChange(isOpen);
  };

  const title = () => {
    const parts: string[] = [];
    if (props.tuneTypeName) parts.push(props.tuneTypeName);
    if (props.genreName) parts.push(`(${props.genreName})`);
    if (parts.length === 0) parts.push("Rhythm Player");
    return parts.join(" ");
  };

  return (
    <DialogPrimitive open={props.open} onOpenChange={handleOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay class="fixed inset-0 z-40 bg-foreground/35 backdrop-blur-[2px]" />
        <DialogPrimitive.Content
          ref={contentRef}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            // The grid badge lives outside the dialog tree, so Kobalte has no trigger ref.
            const focused = document.activeElement;
            invoker = focused instanceof HTMLElement ? focused : undefined;
            requestAnimationFrame(() => {
              contentRef
                ?.querySelector<HTMLButtonElement>(
                  "[data-testid='rhythm-player-close-button']"
                )
                ?.focus();
            });
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (invoker?.isConnected) invoker.focus({ preventScroll: true });
            invoker = undefined;
          }}
          class="fixed left-1/2 top-4 z-50 w-max -translate-x-1/2 outline-none"
          data-testid="rhythm-player-dialog"
        >
          <DialogPrimitive.Title class="sr-only">
            {title()}
          </DialogPrimitive.Title>
          <DialogPrimitive.Description class="sr-only">
            Rhythm practice player dialog
          </DialogPrimitive.Description>

          <Show when={props.open}>
            <RhythmPlayer
              tuneTypeName={props.tuneTypeName}
              tuneId={props.tuneId}
              structure={props.structure}
              genreId={props.genreId}
              genreName={props.genreName}
              onClose={() => handleOpenChange(false)}
            />
          </Show>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive>
  );
};
