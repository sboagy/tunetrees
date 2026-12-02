import { Show } from "solid-js";
import type { ByosProviderId } from "@/lib/byos/types";

type Props = {
  message: string;
  providerId?: ByosProviderId;
  reconnecting: boolean;
  onReconnect: (providerId: ByosProviderId) => void;
};

export function ByosPlaybackError(props: Props) {
  return (
    <div class="my-2 text-sm" role="status">
      <p>{props.message}</p>
      <Show when={props.providerId}>
        {(providerId) => (
          <>
            <p>Reconnect the original account to play this audio.</p>
            <button
              type="button"
              class="min-h-11 underline"
              disabled={props.reconnecting}
              onClick={() => props.onReconnect(providerId())}
            >
              Reconnect storage
            </button>
          </>
        )}
      </Show>
    </div>
  );
}
