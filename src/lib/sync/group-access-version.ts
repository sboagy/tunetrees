/** Invalidate shared views across the providers above and below the auth provider. */
import { createSignal } from "solid-js";

const [groupAccessVersion, setGroupAccessVersion] = createSignal(0);

export { groupAccessVersion };

export function invalidateGroupAccess() {
  setGroupAccessVersion((version) => version + 1);
}
