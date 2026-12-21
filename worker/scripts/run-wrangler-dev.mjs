/** Launch Wrangler with local bindings, propagate shutdown and bound CI retries. */
import { spawn } from "node:child_process";
import { devBindings } from "./dev-bindings.mjs";

const options = process.argv.slice(2);
if (options.length && (options.length !== 1 || options[0] !== "--local"))
  throw new Error(
    "Worker launcher accepts only --local. Configure bindings in the environment."
  );
const root = process.cwd();
const { args, env } = devBindings(root, process.env);
args.push(...options);

const command = process.platform === "win32" ? "npx.cmd" : "npx";
// A local Wrangler proxy disconnect can exit the entire dev server mid-shard.
// Recover only in local CI, with a lifetime limit so persistent failures remain
// failures. Keep the original exit records in the uploaded diagnostic logs.
const maxRestarts = process.env.CI && args.includes("--local") ? 2 : 0;
const useProcessGroup = process.platform !== "win32";
let restarts = 0;
let stopping = false;
let child;
let restartTimer;
let shutdownTimer;

function stopChild(signal) {
  if (!child?.pid) return;
  try {
    // Include npx's Wrangler/workerd descendants, which otherwise can retain
    // the listening port after their immediate parent exits.
    if (useProcessGroup) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopping = true;
    clearTimeout(restartTimer);
    stopChild(signal);
    shutdownTimer ??= setTimeout(() => {
      stopChild("SIGKILL");
      process.exit(1);
    }, 5000);
    shutdownTimer.unref();
  });
}

function startWorker() {
  child = spawn(command, args, {
    stdio: ["inherit", "pipe", "pipe"],
    env,
    detached: useProcessGroup,
  });

  // Do not forward arbitrary CLI diagnostics (including request headers or bindings).
  // Keep useful readiness signals without repeating the matching line.
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => {
      if (/ready on|listening on/i.test(chunk.toString()))
        console.log("[worker-launcher] ready");
    });
  }
  child.on("spawn", () => {
    console.error(
      `[worker-launcher] ${new Date().toISOString()} started pid=${child.pid}`
    );
  });
  child.on("error", (error) => {
    console.error(
      `[worker-launcher] ${new Date().toISOString()} spawn failed code=${error.code ?? "unknown"}`
    );
    process.exitCode = 1;
  });
  child.on("exit", (code, signal) => {
    console.error(
      `[worker-launcher] ${new Date().toISOString()} exited pid=${child.pid} code=${code} signal=${signal}`
    );
    stopChild("SIGKILL");
    if (!stopping && !signal && code !== 0 && restarts < maxRestarts) {
      restarts += 1;
      console.error(
        `[worker-launcher] restarting local CI worker (${restarts}/${maxRestarts}) in 1000ms`
      );
      restartTimer = setTimeout(startWorker, 1000);
      return;
    }
    clearTimeout(shutdownTimer);
    process.exit(code ?? 1);
  });
}

startWorker();
