/** Route Google and media requests and enforce TuneTrees sync restrictions. */
import {
  type GoogleOAuthWorkerEnv,
  handleGoogleOAuthRequest,
} from "./google-oauth";
import generatedWorker from "./index";
import { decodeJwt } from "./jose";
import {
  authenticateMediaRequest,
  getCorsHeaders,
  handleMediaRequest,
  type MediaWorkerEnv,
} from "./media";

type WorkerEnv = MediaWorkerEnv & GoogleOAuthWorkerEnv;

// This can only reject a request. oosync verifies the same bearer token and
// authenticates every forwarded sync before doing any database work.
async function syncRestriction(request: Request): Promise<Response | null> {
  const token = request.headers
    .get("Authorization")
    ?.match(/^Bearer (\S+)$/)?.[1];
  const headers = getCorsHeaders(request);
  if (!token) return new Response("Unauthorized", { status: 401, headers });
  try {
    // A legacy token without the flag can still download, never upload.
    if (decodeJwt(token).is_anonymous === false) return null;
  } catch {
    return new Response("Unauthorized", { status: 401, headers });
  }
  if (!request.body) return null;
  // Leave the original request readable by the generated Worker.
  const payload: unknown = await request
    .clone()
    .json()
    .catch(() => null);
  if (
    !payload ||
    typeof payload !== "object" ||
    !("changes" in payload) ||
    !Array.isArray(payload.changes)
  ) {
    return new Response("Invalid sync request", { status: 400, headers });
  }
  if (payload.changes.length > 0) {
    return new Response("Sync uploads require a registered account", {
      status: 403,
      headers,
    });
  }
  return null;
}

const worker: ExportedHandler<WorkerEnv> = {
  async fetch(request, env, _ctx) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: getCorsHeaders(request),
      });
    }

    const googleOAuthResponse = await handleGoogleOAuthRequest(request, env);
    if (googleOAuthResponse) {
      return googleOAuthResponse;
    }

    const mediaResponse = await handleMediaRequest(request, env);
    if (mediaResponse) {
      return mediaResponse;
    }

    if (
      request.method === "POST" &&
      new URL(request.url).pathname === "/api/sync"
    ) {
      if (
        env.REQUIRE_LIVE_SESSION === "true" &&
        !(await authenticateMediaRequest(request, env))
      ) {
        return new Response("Unauthorized", {
          status: 401,
          headers: getCorsHeaders(request),
        });
      }
      const restriction = await syncRestriction(request);
      if (restriction) return restriction;
      // Always establish a restricted transaction. Missing grants fail closed.
      const syncEnv = { ...env, OOSYNC_RLS_ROLE: "tunetrees_sync" };
      return generatedWorker.fetch(request, syncEnv);
    }
    return generatedWorker.fetch(request, env);
  },
};

export default worker;
