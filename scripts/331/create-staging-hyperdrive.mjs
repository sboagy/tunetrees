/** Compatibility entry point pinned to staging. */
import { pathToFileURL } from "node:url";
import { main } from "./create-hyperdrive.mjs";

export * from "./create-hyperdrive.mjs";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(["staging", ...process.argv.slice(2)]);
