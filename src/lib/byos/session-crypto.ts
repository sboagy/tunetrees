const SESSION_CRYPTO_KEY = "byos-session-crypto-key";
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): ArrayBuffer {
  const decoded = atob(value);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) {
    bytes[index] = decoded.charCodeAt(index);
  }
  return bytes.buffer;
}

async function getSessionCryptoKey(): Promise<CryptoKey> {
  let secret = sessionStorage.getItem(SESSION_CRYPTO_KEY);
  if (!secret) {
    secret = toBase64(crypto.getRandomValues(new Uint8Array(32)));
    sessionStorage.setItem(SESSION_CRYPTO_KEY, secret);
  }
  const keyMaterial = await crypto.subtle.digest(
    "SHA-256",
    textEncoder.encode(secret)
  );
  return crypto.subtle.importKey(
    "raw",
    keyMaterial,
    { name: "AES-GCM" },
    false,
    ["decrypt", "encrypt"]
  );
}

export async function encryptJsonForSession(value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await getSessionCryptoKey();
  const plaintext = textEncoder.encode(JSON.stringify(value));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext)
  );
  return JSON.stringify({
    iv: toBase64(iv),
    data: toBase64(ciphertext),
    v: 1,
  });
}

export async function decryptJsonForSession(
  encrypted: string
): Promise<unknown> {
  const value: unknown = JSON.parse(encrypted);
  if (!value || typeof value !== "object") {
    throw new Error("Invalid encrypted session data.");
  }
  const record = value as Record<string, unknown>;
  if (
    record.v !== 1 ||
    typeof record.iv !== "string" ||
    typeof record.data !== "string"
  ) {
    throw new Error("Invalid encrypted session data.");
  }
  const key = await getSessionCryptoKey();
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(record.iv) },
    key,
    fromBase64(record.data)
  );
  return JSON.parse(textDecoder.decode(plaintext)) as unknown;
}
