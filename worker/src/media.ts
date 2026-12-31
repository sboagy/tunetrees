/** Authenticate media requests and serve only the current environment's vault. */
import {
  createRemoteJWKSet,
  decodeJwt,
  decodeProtectedHeader,
  jwtVerify,
} from "./jose";

export interface MediaWorkerEnv {
  SUPABASE_URL: string;
  REQUIRE_LIVE_SESSION?: string;
  SUPABASE_JWT_SECRET?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  TUNETREES_VAULT?: R2Bucket;
  MEDIA_ENVIRONMENT?: string;
}

const MEDIA_UPLOAD_PATH = "/api/media/upload";
const MEDIA_VIEW_PATH = "/api/media/view";
const USER_ROOT_PREFIX = "users";
const MEDIA_KIND_FORM_FIELD = "mediaKind";
const NOTES_MEDIA_KIND = "notes";
const AUDIO_MEDIA_KIND = "audio";
const MAX_AUDIO_UPLOAD_BYTES = 50 * 1024 * 1024;

type MediaKind = typeof NOTES_MEDIA_KIND | typeof AUDIO_MEDIA_KIND;

type MediaAuthUser = {
  id: string;
};

type UploadFileLike = Blob & {
  name?: string;
  stream?: () => ReadableStream;
};

type MediaUploadResponse = {
  success: boolean;
  time: string;
  data: {
    files: string[];
    isImages: boolean[];
    path: string;
    baseurl: string;
    messages?: string[];
  };
  file: {
    key: string;
    size: number;
    contentType: string;
  };
};

const SUPPORTED_JWT_ALGORITHMS = new Set([
  "HS256",
  "HS384",
  "HS512",
  "RS256",
  "RS384",
  "RS512",
  "ES256",
  "ES384",
  "ES512",
  "PS256",
  "PS384",
  "PS512",
  "EdDSA",
]);

let cachedJwks: ReturnType<typeof createRemoteJWKSet> | null = null;
let cachedJwksUrl: string | null = null;

function getJwks(supabaseUrl: string): ReturnType<typeof createRemoteJWKSet> {
  const jwksUrl = `${supabaseUrl}/auth/v1/.well-known/jwks.json`;
  if (!cachedJwks || cachedJwksUrl !== jwksUrl) {
    cachedJwks = createRemoteJWKSet(new URL(jwksUrl));
    cachedJwksUrl = jwksUrl;
  }
  return cachedJwks;
}

export function getCorsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("Origin");
  const corsHeaders: Record<string, string> = {
    "Access-Control-Allow-Origin": origin || "*",
    "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, Range, apikey, x-client-info",
    Vary: "Origin",
    "Access-Control-Max-Age": "86400",
  };

  if (origin) {
    corsHeaders["Access-Control-Allow-Credentials"] = "true";
  }

  return corsHeaders;
}

function jsonResponse(
  data: unknown,
  status: number,
  corsHeaders: Record<string, string>
) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  });
}

function errorResponse(
  message: string,
  status: number,
  corsHeaders: Record<string, string>
) {
  return jsonResponse({ error: message }, status, corsHeaders);
}

function sanitizeFilename(filename: string) {
  const trimmedName = filename.trim();
  const sanitized = trimmedName
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

  return sanitized.length > 0 ? sanitized.slice(0, 120) : "upload";
}

function getMediaKind(formData: FormData): MediaKind {
  const mediaKind = formData.get(MEDIA_KIND_FORM_FIELD);
  return mediaKind === AUDIO_MEDIA_KIND ? AUDIO_MEDIA_KIND : NOTES_MEDIA_KIND;
}

function buildMediaObjectKey(
  userId: string,
  mediaKind: MediaKind,
  filename: string
) {
  return `${USER_ROOT_PREFIX}/${userId}/${mediaKind}/${crypto.randomUUID()}-${sanitizeFilename(filename)}`;
}

function buildMediaViewUrl(request: Request, key: string) {
  const url = new URL(MEDIA_VIEW_PATH, request.url);
  url.searchParams.set("key", key);
  return url.toString();
}

function isSupportedJwtAlgorithm(algorithm: string) {
  return SUPPORTED_JWT_ALGORITHMS.has(algorithm);
}

function toMediaAuthUser(userId: unknown): MediaAuthUser | null {
  return typeof userId === "string" && userId.length > 0
    ? { id: userId }
    : null;
}

async function verifyJwtLocally(
  token: string,
  env: MediaWorkerEnv
): Promise<MediaAuthUser | null> {
  try {
    const header = decodeProtectedHeader(token);
    const algorithm = header.alg;
    if (!algorithm) {
      return null;
    }
    if (!isSupportedJwtAlgorithm(algorithm)) {
      console.warn("[media.auth] Unsupported JWT algorithm");
      return null;
    }

    let payload: { sub?: unknown } | null = null;
    if (algorithm.startsWith("HS")) {
      if (!env.SUPABASE_JWT_SECRET) {
        return null;
      }
      payload = (
        await jwtVerify(
          token,
          new TextEncoder().encode(env.SUPABASE_JWT_SECRET)
        )
      ).payload;
    } else {
      payload = (await jwtVerify(token, getJwks(env.SUPABASE_URL))).payload;
    }

    if (!payload) {
      return null;
    }

    return toMediaAuthUser(payload.sub);
  } catch {
    console.warn("[media.auth] Local JWT verification failed");
    return null;
  }
}

// Missing or null means unbanned. Require a valid expiry for any reported ban.
function hasBlockingBan(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value !== "string") return true;
  const expiresAt = Date.parse(value);
  return Number.isNaN(expiresAt) || expiresAt > Date.now();
}

async function verifyJwtWithSupabase(
  token: string,
  env: MediaWorkerEnv
): Promise<MediaAuthUser | null> {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) {
    return null;
  }

  const response = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    // Our Workers compatibility date rejects "error". Never forward these
    // credentials to a redirect target. The response.ok check rejects 3xx.
    redirect: "manual",
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    },
  });

  if (!response.ok) {
    return null;
  }

  const data: unknown = await response.json();
  if (!data || typeof data !== "object" || !("id" in data)) {
    return null;
  }
  if ("banned_until" in data && hasBlockingBan(data.banned_until)) {
    return null;
  }
  return toMediaAuthUser(data.id);
}

// Staging refresh recreates users with the same UUID but destroys their sessions.
// Decode only to require a session claim. Supabase Auth verifies the signature,
// user and live session. A failed lookup must never fall back to local JWT checks.
async function verifyLiveSession(token: string, env: MediaWorkerEnv) {
  try {
    const { session_id, sub } = decodeJwt(token);
    if (
      typeof session_id !== "string" ||
      session_id === "00000000-0000-0000-0000-000000000000" ||
      !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(session_id)
    )
      return null;
    const user = await verifyJwtWithSupabase(token, env);
    return user?.id === sub ? user : null;
  } catch {
    return null;
  }
}

/**
 * Authenticates a request against the TuneTrees Supabase session. Media views
 * may use a query token for audio element compatibility; all other routes must
 * use an Authorization header.
 */
export async function authenticateMediaRequest(
  request: Request,
  env: MediaWorkerEnv
) {
  const url = new URL(request.url);
  const allowQueryToken =
    (request.method === "GET" || request.method === "HEAD") &&
    url.pathname === MEDIA_VIEW_PATH;
  const authHeader = request.headers.get("Authorization");
  const bearerToken = authHeader?.startsWith("Bearer ")
    ? authHeader.slice("Bearer ".length)
    : null;
  const token =
    bearerToken || (allowQueryToken ? url.searchParams.get("token") : null);

  if (!token) {
    return null;
  }
  if (env.REQUIRE_LIVE_SESSION === "true") return verifyLiveSession(token, env);

  try {
    // Prefer local verification to avoid an external network call on the
    // common path. If local verification cannot validate the token, fall
    // back to Supabase as a compatibility path.
    const localUser = await verifyJwtLocally(token, env);
    if (localUser) {
      return localUser;
    }
  } catch {
    // Ignore local verification errors and try the remote fallback below.
  }

  try {
    return await verifyJwtWithSupabase(token, env);
  } catch {
    return null;
  }
}

function findUploadedFile(formData: FormData): UploadFileLike | null {
  for (const value of formData.values()) {
    if (value instanceof File) {
      return value;
    }

    if (
      typeof value !== "string" &&
      typeof (value as UploadFileLike).name === "string"
    ) {
      // Some test/runtime shims may provide Blob-like file objects that are not
      // actual File instances but still expose a filename. Accept those too.
      return value;
    }
  }

  return null;
}

function validateUploadedFile(
  file: UploadFileLike,
  mediaKind: MediaKind,
  corsHeaders: Record<string, string>
) {
  if (mediaKind !== AUDIO_MEDIA_KIND) {
    return null;
  }

  if (!file.type?.startsWith("audio/")) {
    return errorResponse(
      "Audio uploads must use an audio/* content type",
      400,
      corsHeaders
    );
  }

  if (file.size > MAX_AUDIO_UPLOAD_BYTES) {
    return errorResponse(
      "Audio uploads are limited to 50 MB",
      413,
      corsHeaders
    );
  }

  return null;
}

async function handleMediaUpload(
  request: Request,
  env: MediaWorkerEnv,
  corsHeaders: Record<string, string>
) {
  if (!env.TUNETREES_VAULT) {
    return errorResponse("Media storage is not configured", 500, corsHeaders);
  }

  const user = await authenticateMediaRequest(request, env);
  if (!user) {
    return errorResponse("Unauthorized", 401, corsHeaders);
  }

  const formData = await request.formData();
  const mediaKind = getMediaKind(formData);
  const file = findUploadedFile(formData);
  if (!file) {
    return errorResponse("No upload file was provided", 400, corsHeaders);
  }

  const validationError = validateUploadedFile(file, mediaKind, corsHeaders);
  if (validationError) {
    return validationError;
  }

  const originalFilename = file.name || "upload";
  const key = buildMediaObjectKey(user.id, mediaKind, originalFilename);
  const contentType = file.type || "application/octet-stream";

  await env.TUNETREES_VAULT.put(
    key,
    typeof file.stream === "function" ? file.stream() : file,
    {
      httpMetadata: {
        contentType,
        contentDisposition: `inline; filename="${sanitizeFilename(originalFilename)}"`,
      },
      customMetadata: {
        ownerUserId: user.id,
        originalFilename,
        sizeBytes: String(file.size),
        uploadedAt: new Date().toISOString(),
      },
    }
  );

  console.info(
    "[media.upload]",
    JSON.stringify({
      userId: user.id,
      key,
      mediaKind,
      sizeBytes: file.size,
      contentType,
    })
  );

  const response: MediaUploadResponse = {
    success: true,
    time: new Date().toISOString(),
    data: {
      files: [buildMediaViewUrl(request, key)],
      isImages: [contentType.startsWith("image/")],
      path: key,
      baseurl: "",
      messages: [],
    },
    file: {
      key,
      size: file.size,
      contentType,
    },
  };

  return jsonResponse(response, 200, corsHeaders);
}

function mediaHeaders(object: R2Object, corsHeaders: Record<string, string>) {
  const headers = new Headers(corsHeaders);
  object.writeHttpMetadata(headers);
  headers.set("Accept-Ranges", "bytes");
  headers.set("Cache-Control", "private, no-store");
  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", "application/octet-stream");
  }
  if (typeof object.size === "number") {
    headers.set("Content-Length", String(object.size));
  }
  if (object.etag) {
    headers.set("ETag", object.etag);
  }
  return headers;
}

function missingMedia(
  request: Request,
  env: MediaWorkerEnv,
  corsHeaders: Record<string, string>
) {
  const headers = new Headers(corsHeaders);
  headers.set("Cache-Control", "private, no-store");
  const staging = env.MEDIA_ENVIRONMENT === "staging";
  if (staging) {
    headers.set("X-TuneTrees-Media", "staging");
    headers.set("Access-Control-Expose-Headers", "X-TuneTrees-Media");
  }
  const message = staging
    ? "This file is unavailable in staging. Staging cannot access production files. Try opening it in production."
    : "Media not found";
  const navigation = request.headers.get("Accept")?.includes("text/html");
  headers.set(
    "Content-Type",
    navigation ? "text/plain; charset=utf-8" : "application/json"
  );
  const body = navigation ? message : JSON.stringify({ error: message });
  return new Response(request.method === "HEAD" ? null : body, {
    status: 404,
    headers,
  });
}

async function handleMediaView(
  request: Request,
  env: MediaWorkerEnv,
  corsHeaders: Record<string, string>
) {
  if (!env.TUNETREES_VAULT) {
    return errorResponse("Media storage is not configured", 500, corsHeaders);
  }

  const user = await authenticateMediaRequest(request, env);
  if (!user) {
    return errorResponse("Unauthorized", 401, corsHeaders);
  }

  const url = new URL(request.url);
  const key = url.searchParams.get("key");
  if (!key) {
    return errorResponse("Missing media key", 400, corsHeaders);
  }

  const userPrefix = `${USER_ROOT_PREFIX}/${user.id}/`;
  if (!key.startsWith(userPrefix)) {
    return errorResponse("Forbidden", 403, corsHeaders);
  }

  // For HEAD requests, use head() to fetch metadata only — no bytes streamed.
  if (request.method === "HEAD") {
    const objectHead = await env.TUNETREES_VAULT.head(key);
    if (!objectHead) {
      return missingMedia(request, env, corsHeaders);
    }
    return new Response(null, {
      status: 200,
      headers: mediaHeaders(objectHead, corsHeaders),
    });
  }

  const requestedRange = request.headers.get("Range");
  const object = requestedRange
    ? await env.TUNETREES_VAULT.get(key, { range: request.headers })
    : await env.TUNETREES_VAULT.get(key);
  if (!object?.body) {
    return missingMedia(request, env, corsHeaders);
  }

  const headers = mediaHeaders(object, corsHeaders);
  const objectRange = "range" in object ? object.range : undefined;
  const offsetRange =
    objectRange && "offset" in objectRange && "length" in objectRange
      ? objectRange
      : null;
  const rangeOffset = offsetRange?.offset;
  const rangeLength = offsetRange?.length;
  const isPartialResponse =
    Boolean(requestedRange) &&
    typeof rangeOffset === "number" &&
    typeof rangeLength === "number" &&
    typeof object.size === "number";

  if (isPartialResponse) {
    headers.set(
      "Content-Range",
      `bytes ${rangeOffset}-${rangeOffset + rangeLength - 1}/${object.size}`
    );
    headers.set("Content-Length", String(rangeLength));
  }

  return new Response(object.body, {
    status: isPartialResponse ? 206 : 200,
    headers,
  });
}

export async function handleMediaRequest(
  request: Request,
  env: MediaWorkerEnv
): Promise<Response | null> {
  const corsHeaders = getCorsHeaders(request);
  const url = new URL(request.url);

  if (request.method === "POST" && url.pathname === MEDIA_UPLOAD_PATH) {
    return handleMediaUpload(request, env, corsHeaders);
  }

  if (
    (request.method === "GET" || request.method === "HEAD") &&
    url.pathname === MEDIA_VIEW_PATH
  ) {
    return handleMediaView(request, env, corsHeaders);
  }

  return null;
}
