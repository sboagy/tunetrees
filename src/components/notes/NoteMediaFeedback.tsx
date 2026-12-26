/** Capture managed image failures outside the editable HTML so messages never enter saved notes. */
import {
  createSignal,
  For,
  onCleanup,
  onMount,
  type ParentComponent,
} from "solid-js";
import { Button } from "@/components/ui/button";
import { isManagedMedia, mediaLoadError } from "@/lib/media/media-load-error";

interface ImageFailure {
  image: HTMLImageElement;
  message: string;
  url: string;
  pending: boolean;
}

export const NoteMediaFeedback: ParentComponent = (props) => {
  let root!: HTMLDivElement;
  const [failures, setFailures] = createSignal<ImageFailure[]>([]);
  const diagnostics = new WeakMap<HTMLImageElement, symbol>();
  const failed = async (event: Event) => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !isManagedMedia(image.src))
      return;
    const url = image.src;
    const request = Symbol();
    diagnostics.set(image, request);
    const message = await mediaLoadError(url, "attachment");
    if (
      diagnostics.get(image) !== request ||
      !root.contains(image) ||
      image.src !== url ||
      image.naturalWidth
    )
      return;
    setFailures((items) => [
      ...items.filter((item) => item.image !== image),
      { image, message, url, pending: false },
    ]);
  };
  const loaded = (event: Event) => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement)) return;
    diagnostics.delete(image);
    setFailures((items) => items.filter((item) => item.image !== image));
  };

  const pruneFailures = () => {
    setFailures((items) => {
      const remaining = items.filter(
        ({ image, url }) => root.contains(image) && image.src === url
      );
      return remaining.length === items.length ? items : remaining;
    });
  };

  const retry = (item: ImageFailure) => {
    if (item.pending || item.image.src !== item.url) return;
    setFailures((items) =>
      items.map((entry) =>
        entry === item ? { ...entry, pending: true } : entry
      )
    );
    item.image.setAttribute("src", item.url);
  };

  onMount(() => {
    root.addEventListener("error", failed, true);
    root.addEventListener("load", loaded, true);
    const observer = new MutationObserver(pruneFailures);
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributeFilter: ["src"],
    });
    onCleanup(() => {
      observer.disconnect();
      root.removeEventListener("load", loaded, true);
      root.removeEventListener("error", failed, true);
    });
  });
  return (
    <div class="contents" ref={root}>
      {props.children}
      <For each={failures()}>
        {(item) => (
          <div role="alert" class="text-sm text-destructive">
            {item.image.alt && <span>{item.image.alt} — </span>}
            {item.message}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={item.pending}
              onClick={() => retry(item)}
            >
              {item.pending ? "Retrying…" : "Retry"}
            </Button>
          </div>
        )}
      </For>
    </div>
  );
};
