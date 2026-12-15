import { Dialog } from "@kobalte/core/dialog";
import { X } from "lucide-solid";
import { marked } from "marked";
import guide from "../../../docs/user/practice-workflows.md?raw";

// Only render the checked-in guide. Its relative Getting Started link needs
// a documentation destination when displayed inside the app.
const html = marked.parse(
  guide.replace(
    "](getting-started.md)",
    "](https://github.com/sboagy/tunetrees/blob/main/docs/user/getting-started.md)"
  ),
  { async: false }
);

export default function PracticeHelpDialog(props: {
  onClose: () => void;
  contentId?: string;
  restoreFocus: () => void;
}) {
  let title: HTMLHeadingElement | undefined;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay class="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Content
          id={props.contentId}
          class="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[min(44rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border bg-background text-foreground shadow-lg"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            queueMicrotask(() => title?.focus({ preventScroll: true }));
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            props.restoreFocus();
          }}
        >
          <header class="flex items-center justify-between border-b px-4 py-2">
            <Dialog.Title
              ref={title}
              tabindex="-1"
              class="text-lg font-semibold"
            >
              Practice Help
            </Dialog.Title>
            <Dialog.CloseButton
              class="flex size-11 items-center justify-center rounded-md hover:bg-accent"
              aria-label="Close Practice Help"
            >
              <X size={18} />
            </Dialog.CloseButton>
          </header>
          <Dialog.Description class="sr-only">
            Choose a question to see more about practicing with a queue.
          </Dialog.Description>
          <article
            aria-label="Practice workflow guide"
            class="min-h-0 overflow-auto p-4 text-sm leading-relaxed [&_h1]:text-xl [&_h1]:font-semibold [&_details]:border-t [&_summary]:cursor-pointer [&_summary]:min-h-11 [&_summary]:content-center [&_summary]:font-medium [&_summary]:focus-visible:outline-ring [&_p]:my-2 [&_ol]:list-decimal [&_ul]:list-disc [&_ol]:pl-6 [&_ul]:pl-6 [&_a]:underline"
            innerHTML={html}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog>
  );
}
