/** Select only runner-local test settings. Supabase supplies its own keys later. */
import { randomUUID } from "node:crypto";

const workerOrigin = "http://localhost:8787";
const ciFields = {
  VITE_WORKER_URL:
    "op://TuneTrees-CI/shared-local/Vite/VITE_WORKER_URL_TUNETREES",
  ALICE_TEST_PASSWORD:
    "op://TuneTrees-CI/shared-local/Test/ALICE_TEST_PASSWORD",
};

export function ciTestSettings(values, readField, ephemeral = false) {
  for (const [key, reference] of Object.entries(ciFields)) {
    if (values[key] !== reference) {
      throw new Error(`Unexpected CI vault reference for ${key}`);
    }
  }
  const settings = {};
  for (const key of ["PYTHONPATH", "GITHUB_REPO", "VITE_R2_AUDIO_BASE_URL"]) {
    if (!values[key] || values[key].startsWith("op://")) {
      throw new Error(`Expected a public CI setting for ${key}`);
    }
    settings[key] = values[key];
  }

  if (!ephemeral && readField(values.VITE_WORKER_URL) !== workerOrigin) {
    throw new Error("CI requires the local Worker at http://localhost:8787.");
  }
  settings.VITE_WORKER_URL = workerOrigin;
  const password = ephemeral
    ? randomUUID()
    : readField(values.ALICE_TEST_PASSWORD);
  if (
    !password?.trim() ||
    password.startsWith("op://") ||
    /[\r\n]/.test(password)
  ) {
    throw new Error("Expected a resolved single-line CI test password.");
  }
  return { settings, password };
}
