/** Drain both Supabase streams without disclosing local credentials. */
import { failureCategory, summarizeLines } from "./lib/safe-diagnostics.mjs";

summarizeLines(process.stdin, failureCategory, (reason) =>
  console.error(`[Supabase startup] ${reason}`)
);
