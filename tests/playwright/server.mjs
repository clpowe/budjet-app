// Keep the CLI away from the developer's .env, deployment selection and database.
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";

const origin = new URL(process.env.E2E_ORIGIN);
const cwd = mkdtempSync(join(tmpdir(), "daily-funds-pw-"));
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/^(CONVEX_|NUXT_|BETTER_AUTH_|SITE_URL$)/.test(key)) delete env[key];
}
env.CONVEX_AGENT_MODE = "anonymous";
env.NUXT_TELEMETRY_DISABLED = "1";
// Lets a spec run operator functions against this throwaway backend, never another one.
const handoff = join(tmpdir(), `daily-funds-pw-${origin.port}.json`);
writeFileSync(handoff, JSON.stringify({ cwd }));
const children = new Set();
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  if (!children.size) process.exit(code);
  setTimeout(() => process.exit(code), 5000).unref();
  process.exitCode = code;
}
process.on("SIGTERM", () => stop(0));
process.on("SIGINT", () => stop(0));
process.on("exit", () => {
  rmSync(cwd, { recursive: true, force: true });
  rmSync(handoff, { force: true });
});
function start(command, args) {
  const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  children.add(child);
  child.on("exit", (code) => {
    children.delete(child);
    if (!stopping) stop(code || 1);
  });
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stdout);
  return child;
}
for (const file of ["app", "public", "shared", "nuxt.config.ts", "package.json"]) {
  cpSync(file, join(cwd, file), { recursive: true });
}
symlinkSync(resolve("node_modules"), join(cwd, "node_modules"), "dir");
// Better Auth reads SITE_URL during route registration. Add the routes after setting it.
cpSync("convex", join(cwd, "convex"), {
  recursive: true,
  filter: (path) => path !== "convex/http.ts",
});
const cli = resolve("node_modules/.bin/convex");
const backend = start(cli, [
  "dev",
  "--typecheck",
  "disable",
  "--codegen",
  "disable",
  "--tail-logs",
  "disable",
]);
let configured = false;
function ready(chunk) {
  if (stopping || !chunk.toString().includes("Convex functions ready!")) return;
  if (!configured) {
    const local = parseEnv(readFileSync(join(cwd, ".env.local"), "utf8"));
    for (const url of [local.CONVEX_URL, local.CONVEX_SITE_URL]) {
      if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) throw new Error("Expected local Convex URLs");
    }
    env.NUXT_PUBLIC_CONVEX_URL = local.CONVEX_URL;
    env.NUXT_PUBLIC_CONVEX_SITE_URL = local.CONVEX_SITE_URL;
    writeFileSync(
      join(cwd, "auth.env"),
      "SITE_URL=" +
        origin.origin +
        "\nBETTER_AUTH_SECRET=" +
        randomBytes(32).toString("hex") +
        "\n",
    );
    execFileSync(cli, ["env", "set", "--from-file", "auth.env"], { cwd, env, stdio: "inherit" });
    configured = true;
    cpSync("convex/http.ts", join(cwd, "convex/http.ts"));
    return;
  }
  backend.stdout.off("data", ready);
  backend.stderr.off("data", ready);
  start(resolve("node_modules/.bin/nuxt"), [
    "dev",
    "--no-fork",
    "--host",
    origin.hostname,
    "--port",
    origin.port,
  ]);
}
backend.stdout.on("data", ready);
backend.stderr.on("data", ready);
