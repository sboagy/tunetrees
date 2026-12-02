import { afterEach, describe, expect, it } from "vitest";
import {
  decryptJsonForSession,
  encryptJsonForSession,
} from "@/lib/byos/session-crypto";

afterEach(() => sessionStorage.clear());

describe("session-encrypted BYOS return markers", () => {
  it("decrypts a marker encrypted for the current browser session", async () => {
    const marker = { userId: "alice", providerId: "google-drive" };
    const encrypted = await encryptJsonForSession(marker);
    expect(JSON.parse(encrypted)).not.toMatchObject(marker);
    await expect(decryptJsonForSession(encrypted)).resolves.toEqual(marker);
  });

  it("rejects ciphertext when the session key is unavailable", async () => {
    const encrypted = await encryptJsonForSession({
      userId: "alice",
      providerId: "google-drive",
    });
    sessionStorage.removeItem("byos-session-crypto-key");
    await expect(decryptJsonForSession(encrypted)).rejects.toThrow();
  });
});
