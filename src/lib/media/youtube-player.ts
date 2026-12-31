/** Minimal IFrame API surface. Load the external SDK only on first video use. */
export interface VideoPlayer {
  destroy(): void;
  playVideo(): void;
  pauseVideo(): void;
  getCurrentTime(): number;
  getDuration(): number;
  getAvailablePlaybackRates(): number[];
  getPlaybackRate(): number;
  setPlaybackRate(rate: number): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
}

interface YouTubeApi {
  Player: new (
    element: HTMLElement,
    options: {
      videoId: string;
      width: string;
      height: string;
      playerVars: { origin: string; playsinline: number; start: number };
      events: {
        onReady: () => void;
        onAutoplayBlocked: () => void;
        onError: (event: { data: number }) => void;
        onStateChange: (event: { data: number }) => void;
        onPlaybackRateChange: (event: { data: number }) => void;
      };
    }
  ) => VideoPlayer;
}

const sdk = globalThis as typeof globalThis & {
  YT?: YouTubeApi;
  onYouTubeIframeAPIReady?: () => void;
};
let pending: Promise<YouTubeApi> | undefined;

export function loadYouTubeApi() {
  if (sdk.YT?.Player) return Promise.resolve(sdk.YT);
  pending ??= new Promise<YouTubeApi>((resolve, reject) => {
    const script = document.createElement("script");
    const previous = sdk.onYouTubeIframeAPIReady;
    const failed = () => {
      clearTimeout(timer);
      sdk.onYouTubeIframeAPIReady = previous;
      script.remove();
      pending = undefined;
      reject(new Error("YouTube did not load"));
    };
    const timer = globalThis.setTimeout(failed, 15000);
    sdk.onYouTubeIframeAPIReady = () => {
      if (!sdk.YT?.Player) return failed();
      clearTimeout(timer);
      script.onerror = null;
      sdk.onYouTubeIframeAPIReady = previous;
      resolve(sdk.YT);
      previous?.();
    };
    script.onerror = failed;
    script.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(script);
  });
  return pending;
}
