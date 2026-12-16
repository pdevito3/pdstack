// Starts and stops the disposable Forgejo servers in compose.yaml, and makes
// the admin user and a token on each. Used by live.mjs and record.mjs.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const COMPOSE = fileURLToPath(new URL("./compose.yaml", import.meta.url));
export const SERVERS = { forgejo17: { port: 3017, version: "17.0.3" }, forgejo15: { port: 3015, version: "15.0.13" } };
export const USER = "forge";

function compose(args, env = {}) {
  const result = spawnSync("docker", ["compose", "-f", COMPOSE, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
  if (result.status !== 0) throw new Error(`docker compose ${args.join(" ")} failed:\n${result.stderr}`);
  return result.stdout.trim();
}

const forgejo = (service, args) => compose(["exec", "-T", "-u", "git", service, "forgejo", ...args]);

export function dockerAvailable() {
  return spawnSync("docker", ["compose", "version"], { encoding: "utf8" }).status === 0 && spawnSync("docker", ["info"], { encoding: "utf8" }).status === 0;
}

/** Starts both servers and the runner, and returns { forgejo17: { web, token }, forgejo15: { web, token } }. */
export function start() {
  compose(["up", "-d", "--wait", "forgejo17", "forgejo15"]);
  const secret = randomBytes(20).toString("hex");
  forgejo("forgejo17", ["forgejo-cli", "actions", "register", "--name", "live-runner", "--labels", "debian:host", "--secret", secret]);
  compose(["up", "-d", "runner"], { RUNNER_SECRET: secret });
  const servers = {};
  for (const [service, { port }] of Object.entries(SERVERS)) {
    try {
      forgejo(service, ["admin", "user", "create", "--admin", "--username", USER, "--password", randomBytes(12).toString("hex"), "--email", `${USER}@example.com`, "--must-change-password=false"]);
    } catch (error) {
      if (!/already exists/.test(error.message)) throw error;
    }
    const token = forgejo(service, ["admin", "user", "generate-access-token", "--username", USER, "--token-name", `live-${randomBytes(4).toString("hex")}`, "--scopes", "all", "--raw"]).split("\n").at(-1);
    servers[service] = { web: `http://localhost:${port}`, token };
  }
  return servers;
}

export function stop() {
  compose(["down", "--volumes", "--remove-orphans"]);
}
