import { captureReferenceDraft, safeReturnPath } from "./draft-store";
import { type ByosProviderOptions, createByosProviders } from "./providers";
import { DEFAULT_STORAGE_FOLDER } from "./storage-config";
import type { ByosConnectionStatus, ByosProviderId } from "./types";

export const BYOS_CALLBACK_PATH = "/byos/callback";

export function buildByosRedirectUri(providerId: ByosProviderId) {
  const url = new URL(BYOS_CALLBACK_PATH, globalThis.location.origin);
  url.searchParams.set("provider", providerId);
  return url.toString();
}

/**
 * Coordinates provider adapters without making tokens part of application
 * state. The owner supplies the authenticated TuneTrees session only when the
 * Google Worker proxy needs to authenticate a token exchange.
 */
export function createByosProviderManager(options: ByosProviderOptions) {
  const providers = createByosProviders(options);

  return {
    providers,
    beginAuthorization(providerId: ByosProviderId) {
      return providers[providerId].beginAuthorization(
        buildByosRedirectUri(providerId)
      );
    },
    completeAuthorization(
      providerId: ByosProviderId,
      callbackUrl = new URL(globalThis.location.href),
      requireRefreshToken = false
    ): Promise<ByosConnectionStatus> {
      return providers[providerId].completeAuthorization(
        callbackUrl,
        buildByosRedirectUri(providerId),
        requireRefreshToken
      );
    },
  };
}

export async function reconnectByosProvider(
  options: ByosProviderOptions,
  providerId: ByosProviderId
) {
  const manager = createByosProviderManager(options);
  if (!manager.providers[providerId].isConfigured()) {
    throw new Error(
      "This storage provider is not configured for this environment."
    );
  }
  await captureReferenceDraft();
  sessionStorage.setItem("byos-restore-draft", options.userId);
  sessionStorage.setItem(
    "byos-oauth-return",
    JSON.stringify({
      userId: options.userId,
      providerId,
      folderName: DEFAULT_STORAGE_FOLDER,
      reconnectOnly: true,
      returnPath: safeReturnPath(location.href),
      createdAt: Date.now(),
    })
  );
  await manager.beginAuthorization(providerId);
}
