/** Exercise the last membership read of a sync cycle without another sync tick. */
import { afterEach, expect, it, vi } from "vitest";
import { readGroupAccess } from "@/lib/sync/group-access";

afterEach(() => {
  vi.useRealTimers();
});

it("recovers a gateway failure in the same sync", async () => {
  vi.useFakeTimers();
  const snapshot = {
    status: 200,
    data: { subject: "owner", groups: [], contacts: [] },
  };
  const read = vi
    .fn()
    .mockResolvedValueOnce({ status: 502 })
    .mockResolvedValue(snapshot);
  const pending = readGroupAccess(read, vi.fn());
  await vi.runAllTimersAsync();
  expect(await pending).toBe(snapshot);
  expect(read).toHaveBeenCalledTimes(2);
});

it.each([200, 401, 403, 502, 503, 504])(
  "bounds requests for HTTP %i",
  async (status) => {
    vi.useFakeTimers();
    const result = { status };
    const read = vi.fn().mockResolvedValue(result);
    const pending = readGroupAccess(read, vi.fn());
    await vi.runAllTimersAsync();
    expect(await pending).toBe(result);
    expect(read).toHaveBeenCalledTimes(status >= 502 ? 2 : 1);
  }
);

it("does not retry under a replacement account", async () => {
  vi.useFakeTimers();
  const read = vi.fn().mockResolvedValue({ status: 502 });
  const check = vi
    .fn()
    .mockImplementationOnce(() => {})
    .mockImplementation(() => {
      throw new Error("Sync owner changed.");
    });
  const rejected = expect(readGroupAccess(read, check)).rejects.toThrow(
    "Sync owner changed."
  );
  await vi.runAllTimersAsync();
  await rejected;
  expect(read).toHaveBeenCalledTimes(1);
});
