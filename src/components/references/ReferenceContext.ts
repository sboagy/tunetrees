/** Lightweight reference actions for grid cells and the sidebar (T2). */
import { createContext, useContext } from "solid-js";
import type { MediaAsset } from "@/lib/db/queries/media-assets";
import type { FavoriteReference } from "@/lib/db/queries/references";

export type AudioSaveState = "failed" | "retrying";

export const ReferenceContext = createContext<{
  favoriteFor: (tuneId: string) => FavoriteReference | undefined;
  refreshFavorites: () => void;
  audioSaveState: (id: string) => AudioSaveState | undefined;
  openReference: (
    reference: FavoriteReference,
    invoker: HTMLButtonElement,
    sidebar?: { asset?: MediaAsset }
  ) => Promise<void>;
}>();

export function useReferences() {
  const context = useContext(ReferenceContext);
  if (!context) throw new Error("References require a ReferenceProvider");
  return context;
}

export const defaultAudioTitle = (filename: string) =>
  filename.replace(/\.[^.]+$/, "");
