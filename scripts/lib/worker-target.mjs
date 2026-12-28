/** Reviewed Worker targets. Never infer a new binding from a configuration name. */
export const workerTargets = {
  staging: {
    project: "afnliqwoyaugazlpxbrh",
    id: "fbba2798d14b48e19804c218322eed67",
    name: "tunetrees-sync-worker-staging",
  },
  production: {
    project: "pjxuonglsvouttihjven",
    // Replace only after verifying the dedicated production Hyperdrive.
    id: null,
    name: "tunetrees-sync-worker",
  },
};

export function checkBinding(target, config) {
  const expected = workerTargets[target];
  if (!expected?.id)
    throw new Error(
      "Dedicated Worker Hyperdrive has not been provisioned for this target."
    );
  const [binding] = config.hyperdrive ?? [];
  if (
    config.name !== expected.name ||
    config.hyperdrive?.length !== 1 ||
    binding?.binding !== "HYPERDRIVE" ||
    binding.id !== expected.id ||
    config.vars?.BYPASS_HYPERDRIVE === "true" ||
    config.vars?.DATABASE_URL
  )
    throw new Error(
      "Unexpected Worker name, Hyperdrive binding or direct database override."
    );
}
