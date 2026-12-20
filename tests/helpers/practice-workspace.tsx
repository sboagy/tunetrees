/** Mount the same practice toolbar and mobile action slot as the app for grid tests. */

import { vi } from "vitest";
import {
  MobileControlBarProvider,
  useMobileControlBar,
} from "@/components/layout/MobileControlBarContext";
import { PracticeWorkspace } from "@/routes/practice/CombinedPractice";

// The tune-set editor imports the application router and is outside these queue tests.
vi.mock("@/components/tune-sets/TuneSetFilterDialog", () => ({
  TuneSetFilterDialog: () => null,
}));
function MobileActions() {
  const controls = useMobileControlBar();
  return <>{controls.mobileContent()}</>;
}
export function TestPracticeWorkspace(
  props: Parameters<typeof PracticeWorkspace>[0]
) {
  return (
    <MobileControlBarProvider>
      <MobileActions />
      <PracticeWorkspace {...props} />
    </MobileControlBarProvider>
  );
}
