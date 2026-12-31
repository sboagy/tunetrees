/** Both resource providers must observe an access change without remounting. */
import { cleanup, render } from "@solidjs/testing-library";
import { afterEach, expect, it } from "vitest";
import {
  GroupsDialogProvider,
  useGroupsDialog,
} from "../src/contexts/GroupsDialogContext";
import {
  CurrentTuneSetProvider,
  useCurrentTuneSet,
} from "../src/lib/context/CurrentTuneSetContext";
import { invalidateGroupAccess } from "../src/lib/sync/group-access-version";

afterEach(cleanup);

it("invalidates mounted group and setlist consumers together", () => {
  function Versions() {
    const { groupListVersion } = useGroupsDialog();
    const { tuneSetListChanged } = useCurrentTuneSet();
    const groups = groupListVersion();
    const lists = tuneSetListChanged();
    return (
      <output>
        {groupListVersion() - groups},{tuneSetListChanged() - lists}
      </output>
    );
  }
  const { container } = render(() => (
    <GroupsDialogProvider>
      <CurrentTuneSetProvider>
        <Versions />
      </CurrentTuneSetProvider>
    </GroupsDialogProvider>
  ));
  expect(container.textContent).toBe("0,0");
  invalidateGroupAccess();
  expect(container.textContent).toBe("1,1");
});
