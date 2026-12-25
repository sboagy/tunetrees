/** Check the navigation and drawer gates without a live Supabase session. */
import { render } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { AIChatDrawer } from "@/components/ai/AIChatDrawer";
import { canOpenPracticeAssistant } from "@/lib/ai/availability";

vi.mock("@/lib/ai/context", () => ({ useChat: vi.fn() }));
vi.mock("@/lib/ai/tool-executor", () => ({ executeToolCall: vi.fn() }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: vi.fn() }));

afterEach(() => vi.unstubAllEnvs());

it("hides the assistant by default on a supported tab", () => {
  vi.stubEnv("VITE_ENABLE_PRACTICE_ASSISTANT", undefined);
  expect(canOpenPracticeAssistant("?tab=practice")).toBe(false);
});

it("ignores an open request while disabled", () => {
  vi.stubEnv("VITE_ENABLE_PRACTICE_ASSISTANT", "false");
  const { container } = render(() => <AIChatDrawer isOpen onClose={vi.fn()} />);
  expect(container.childElementCount).toBe(0);
});

it.each(["practice", "catalog", "repertoire", "analysis"])(
  "allows explicit opt-in on %s",
  (tab) => {
    vi.stubEnv("VITE_ENABLE_PRACTICE_ASSISTANT", "true");
    expect(canOpenPracticeAssistant(`?tab=${tab}`)).toBe(true);
  }
);

it("keeps the assistant off unsupported tabs even with opt-in", () => {
  vi.stubEnv("VITE_ENABLE_PRACTICE_ASSISTANT", "true");
  expect(canOpenPracticeAssistant("?tab=setlists")).toBe(false);
});
