/**
 * Add Tunes Dialog Component
 *
 * Modal dialog for adding tunes from backlog to the practice queue.
 * User specifies how many tunes to add (default: 5).
 *
 * @module components/practice/AddTunesDialog
 */

import { Plus } from "lucide-solid";
import type { Component } from "solid-js";
import { createEffect, createUniqueId } from "solid-js";
import { Button } from "@/components/ui/button";
import type { QueueWindow } from "../../lib/utils/practice-day";

export interface AddTunesDialogProps {
  /** Whether dialog is open */
  isOpen: boolean;
  destination?: QueueWindow;
  /** Callback when user clicks Add */
  onConfirm: (count: number) => void;
  /** Callback when user clicks Cancel or closes */
  onClose: () => void;
}

export const AddTunesDialog: Component<AddTunesDialogProps> = (props) => {
  let dialog!: HTMLDialogElement;
  let countInput!: HTMLInputElement;
  const titleId = createUniqueId();

  createEffect(() => {
    if (props.isOpen) dialog.showModal();
    else if (dialog.open) dialog.close();
  });

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
      class="fixed inset-0 m-0 h-full max-h-none w-full max-w-none items-center justify-center bg-transparent p-4 text-inherit open:flex backdrop:bg-black/50"
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label="Dismiss Add More Tunes"
        onClick={props.onClose}
        class="absolute inset-0 h-full w-full"
      />
      <form
        class="relative max-h-full w-full max-w-md overflow-y-auto rounded-lg border border-gray-200 bg-white p-6 shadow-xl dark:border-gray-700 dark:bg-gray-900"
        onSubmit={(event) => {
          event.preventDefault();
          if (countInput.reportValidity())
            props.onConfirm(countInput.valueAsNumber);
        }}
      >
        {/* Header */}
        <header class="flex justify-between items-center w-full mb-4">
          <div class="flex flex-1 justify-start">
            <Button type="button" onClick={props.onClose} variant="outline">
              Cancel
            </Button>
          </div>
          <div class="flex min-w-0 flex-1 justify-center px-3">
            <h2
              id={titleId}
              class="text-center text-xl font-semibold text-gray-900 dark:text-gray-100"
            >
              Add More Tunes
            </h2>
          </div>
          <div class="flex flex-1 justify-end">
            <Button type="submit" variant="default">
              <Plus size={16} />
              Add
            </Button>
          </div>
        </header>

        {/* Content */}
        <div class="mb-6">
          <p class="text-gray-600 dark:text-gray-400 mb-4">
            Choose how many tunes to add to {props.destination?.queueDate} (
            {props.destination?.queueTimeZone ?? "timezone unknown"}).
          </p>

          <label class="block">
            <span class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
              Count
            </span>
            <input
              type="number"
              min="1"
              max="50"
              ref={countInput}
              required
              value="5"
              class="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              autofocus
            />
          </label>
        </div>
      </form>
    </dialog>
  );
};
