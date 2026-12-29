/** Compatibility entry point pinned to staging. */
import { pathToFileURL } from "node:url";
import { main } from "./create-login.mjs";

export * from "./create-login.mjs";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(["staging", ...process.argv.slice(2)]);
