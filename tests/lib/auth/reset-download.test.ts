/** Verify reset progress while the replacement worker waits between startup attempts. */
import { createRoot } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { createLocalResetStatus } from "@/components/auth/LocalResetStatus";
import { createResetDownload } from "@/lib/sync/reset-download";

vi.mock("solid-sonner", () => ({ toast: { success: vi.fn() } }));

afterEach(() => {
  vi.useRealTimers();
});

it("keeps progress visible until a successful retry after the first download fails", async () => {
  vi.useFakeTimers();
  const download = createResetDownload();
  const { status, dispose } = createRoot((dispose) => ({
    status: createLocalResetStatus(() => "owner"),
    dispose,
  }));
  try {
    const pending = status.track("owner", (report) => {
      report("downloading");
      return download.wait(() => true);
    });
    download.onSyncComplete({ success: false, errors: ["network"] });
    await vi.advanceTimersByTimeAsync(500);
    expect(status.phase()).toBe("downloading");
    expect(status.error()).toBeUndefined();
    download.onSyncComplete({ success: true });
    await vi.advanceTimersByTimeAsync(200);
    await pending;
    expect(status.phase()).toBeUndefined();
    expect(status.error()).toBeUndefined();
  } finally {
    dispose();
  }
});

it("stops waiting when startup retries are exhausted", async () => {
  vi.useFakeTimers();
  const download = createResetDownload();
  const pending = download.wait(() => true);
  download.onStartupError();
  await vi.advanceTimersByTimeAsync(200);
  await expect(pending).resolves.toBeUndefined();
});
