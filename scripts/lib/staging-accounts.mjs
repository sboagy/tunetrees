/** Derive staging identities from application UUIDs without reading production Auth. */
import bcrypt from "bcryptjs";

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const email = /^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i;

function parseAccounts(json) {
  try {
    const entries = JSON.parse(json);
    if (Array.isArray(entries)) return entries;
  } catch {
    // Parser diagnostics can include private account fields.
  }
  throw new Error("Expected a staging account JSON array.");
}

function accountKey(entry) {
  if (
    typeof entry?.id !== "string" ||
    !uuid.test(entry.id) ||
    typeof entry.email !== "string" ||
    !email.test(entry.email)
  )
    throw new Error("Each staging account needs a UUID and email.");
  return entry.email.toLowerCase();
}

export function stagingAccounts(testJson, privateJson, testPassword) {
  const accounts = new Map();
  const emails = new Set();
  const passwords = new Set([testPassword]);
  function add(entry, kind, passwordHash) {
    const address = accountKey(entry);
    if (accounts.has(entry.id) || emails.has(address)) {
      throw new Error("Duplicate staging account UUID or email.");
    }
    emails.add(address);
    accounts.set(entry.id, { address, kind, passwordHash });
  }

  const testHash = bcrypt.hashSync(testPassword, 10);
  for (const entry of parseAccounts(testJson)) {
    if (!accountKey(entry).endsWith(".test")) {
      throw new Error("Only .test accounts may use the shared test password.");
    }
    add(entry, "test", testHash);
  }
  for (const entry of parseAccounts(privateJson)) {
    const address = accountKey(entry);
    if (address.endsWith(".test") || address.endsWith(".invalid")) {
      throw new Error("Invitations require a real, verified email address.");
    }
    if (entry.method === "google" && entry.password === undefined) {
      add(entry, "google", "");
      continue;
    }
    const password = entry.password;
    if (
      entry.method !== "password" ||
      typeof password !== "string" ||
      password.trim().length < 16 ||
      Buffer.byteLength(password) > 72 ||
      passwords.has(password)
    ) {
      throw new Error(
        "Use google without a password or a unique staging password (16 characters minimum, 72 bytes maximum)."
      );
    }
    passwords.add(password);
    add(entry, "password", bcrypt.hashSync(password, 10));
  }
  return accounts;
}

// Read owner IDs from the very same snapshot as the restore. PostgreSQL COPY
// text escapes embedded tabs and newlines. UUIDs themselves need no decoding.

function copyHeader(line) {
  const header =
    /^COPY (?:public|"public")\."?(\w+)"? \((.+)\) FROM stdin;$/.exec(line);
  if (!header) throw new Error("Expected only public application COPY blocks.");
  const table = header[1];
  if (table !== "user_profile" && table !== "rhythm_patterns") return { table };
  const columns = header[2].replaceAll('"', "").split(/,\s*/);
  const index = columns.indexOf(table === "user_profile" ? "id" : "user_id");
  if (index < 0) throw new Error("Missing staging owner column.");
  return { table, index };
}

function collectOwnerId(ids, block, line) {
  if (block.index === undefined) return;
  const value = line.split("\t")[block.index];
  if (value === String.raw`\N` && block.table === "rhythm_patterns") return;
  if (!value || !uuid.test(value))
    throw new Error("Invalid staging owner UUID.");
  ids.add(value);
}

function collectSnapshot(sql) {
  const ids = new Set();
  const tables = new Set();
  let block;
  for (const line of sql.split(/\r?\n/)) {
    if (!block) {
      if (line.startsWith("COPY ")) {
        block = copyHeader(line);
        tables.add(block.table);
      }
      continue;
    }
    if (line === String.raw`\.`) {
      block = undefined;
      continue;
    }
    collectOwnerId(ids, block, line);
  }
  if (!tables.has("user_profile") || block)
    throw new Error("Incomplete staging profile dump.");
  return { ids, tables };
}

export function stagingAccountRows(sql, accounts) {
  const { ids, tables } = collectSnapshot(sql);
  for (const [id, account] of accounts) {
    if (account.kind === "test") ids.add(id);
    else if (!ids.has(id))
      throw new Error("Invited staging account is missing from the snapshot.");
  }
  // Only validated addresses, UUIDs, fixed labels and bcrypt output enter COPY.
  const rows = Array.from(ids, (id) => {
    const account = accounts.get(id);
    const fields = [
      id,
      account?.address ?? `scrubbed-${id}@staging.invalid`,
      account?.kind ?? "disabled",
      account?.passwordHash ?? "",
    ];
    return `${fields.join("\t")}\n`;
  }).join("");
  return { rows, tables };
}
