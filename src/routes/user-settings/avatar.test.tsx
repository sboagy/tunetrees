/** Verify account-specific controls in the Avatar page shared by both Settings entry points. */
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import AvatarSettings from "./avatar";

const auth = vi.hoisted(() => ({ guest: true }));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    user: () => ({ id: "owner" }),
    isAnonymous: () => auth.guest,
    localDb: () => ({
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [
              { avatarUrl: "https://example.org/avatar.png" },
            ],
          }),
        }),
      }),
    }),
  }),
}));
vi.mock("@/lib/supabase/client", () => ({ supabase: {} }));

afterEach(cleanup);

it("keeps built-in avatars and the preview available to guests without storage controls", async () => {
  auth.guest = true;
  const { container } = render(() => <AvatarSettings />);
  expect(await screen.findByAltText("Current avatar")).toBeTruthy();
  expect(screen.getByAltText("flute")).toBeTruthy();
  expect(screen.getByText(/require a registered account/)).toBeTruthy();
  expect(container.querySelector('input[type="file"]')).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Delete custom avatar" })
  ).toBeNull();
});

it("offers registered users upload and removal for a custom avatar", async () => {
  auth.guest = false;
  const { container } = render(() => <AvatarSettings />);
  expect(
    await screen.findByRole("button", { name: "Delete custom avatar" })
  ).toBeTruthy();
  expect(container.querySelector('input[type="file"]')).toBeInstanceOf(
    HTMLInputElement
  );
});
