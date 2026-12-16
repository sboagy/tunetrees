/** Shared title action for table and stacked rows. Audio opens in the player,
 * web references use normal links, and plain text leaves activation to the row.
 */
import { Show, useContext } from "solid-js";
import { ReferenceContext } from "@/components/references/ReferenceContext";
import { hasHttpProtocol } from "@/lib/utils/url";

interface TuneTitleProps {
  tuneId: string;
  title: string;
  primaryOrigin?: string | null;
  idForeign?: string | null;
  stacked?: boolean;
}

export function TuneTitle(props: TuneTitleProps) {
  const references = useContext(ReferenceContext);
  const favorite = () => references?.favoriteFor(props.tuneId);
  const audio = () => {
    const ref = favorite();
    return ref?.refType === "audio" ? ref : undefined;
  };
  const href = () => {
    const url = favorite()?.url;
    if (url && hasHttpProtocol(url)) return url;
    if (props.primaryOrigin === "irishtune.info" && props.idForeign)
      return `https://www.irishtune.info/tune/${props.idForeign}/`;
    return undefined;
  };
  const actionClass = `cursor-pointer text-left text-blue-700 dark:text-blue-300 hover:underline focus-visible:outline-2 focus-visible:outline-ring [@media(any-pointer:coarse)]:min-h-11 [@media(any-pointer:coarse)]:min-w-11 ${props.stacked ? "pointer-events-auto relative z-20" : "font-semibold"}`;
  return (
    <Show
      when={audio()}
      fallback={
        <Show when={href()} fallback={<span>{props.title}</span>}>
          {(url) => (
            <a
              href={url()}
              target="_blank"
              rel="noopener noreferrer"
              class={`inline-flex items-center ${actionClass}`}
              onClick={(event) => event.stopPropagation()}
              on:dblclick={(event) => event.stopPropagation()}
            >
              {props.title}
            </a>
          )}
        </Show>
      }
    >
      {(recording) => (
        <button
          type="button"
          class={actionClass}
          data-testid="tune-title-audio"
          aria-label={`Open audio player for ${props.title}`}
          title={recording().title || "Open favorite audio"}
          on:dblclick={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            void references?.openReference(recording(), event.currentTarget);
          }}
        >
          {props.title}
        </button>
      )}
    </Show>
  );
}
