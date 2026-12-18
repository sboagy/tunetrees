/** A starter's required genres can be selected before SQLite is ready. */
import { cleanup, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { OnboardingOverlay } from "@/components/onboarding/OnboardingOverlay";

const [localDb, setDb] = createSignal<object | null>(null);
const [userIdInt, setProfile] = createSignal<string | null>(null);

vi.mock("@solidjs/router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    localDb,
    user: () => ({ id: "anonymous" }),
    userIdInt,
    remoteSyncDownCompletionVersion: () => 0,
  }),
}));
vi.mock("@/lib/context/OnboardingContext", () => ({
  useOnboarding: () => ({
    needsOnboarding: () => true,
    onboardingStep: () => "choose-genres",
    chosenStarterTemplateId: () => "rs500-starter",
  }),
}));
vi.mock("@/lib/context/CurrentRepertoireContext", () => ({
  useCurrentRepertoire: () => ({}),
}));
vi.mock("@/lib/db/queries/user-genre-selection", () => ({
  getGenresWithSelection: async () => [{ id: "Rock", name: "Rock" }],
}));

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDivElement.prototype, "scrollIntoView");
});

it("keeps Continue disabled until the local profile exists, even with required genres selected", async () => {
  // The genre picker scrolls its selected row on the next frame. jsdom lacks this method.
  Object.defineProperty(HTMLDivElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  render(() => <OnboardingOverlay />);
  const proceed = screen.getByRole<HTMLButtonElement>("button", {
    name: "Continue",
  });
  expect(proceed.disabled).toBe(true);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Cancel" }).disabled
  ).toBe(false);

  setDb({});
  const rock = await screen.findByRole<HTMLInputElement>("checkbox", {
    name: /Rock/,
  });
  expect(rock.checked).toBe(true);
  expect(proceed.disabled).toBe(true);

  const preparing = "Preparing your profile on this device…";
  expect(screen.getByText(preparing)).toBeTruthy();

  setProfile("anonymous");
  expect(proceed.disabled).toBe(false);
  expect(screen.queryByText(preparing)).toBeNull();
  await new Promise(requestAnimationFrame);
});
