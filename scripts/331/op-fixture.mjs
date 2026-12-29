/** Give mocked vault reads a trusted path independent of the Node installation's permissions. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

const directory = mkdtempSync(join(tmpdir(), "tt-331-op-"));
after(() => rmSync(directory, { recursive: true, force: true }));
export const mockOpPath = join(directory, "op");
// Fail closed if a test accidentally uses the real subprocess runner.
writeFileSync(mockOpPath, "#!/bin/sh\nexit 1\n", { mode: 0o700, flag: "wx" });
