// A Forgejo stand-in for unit tests: serves the responses record.mjs captured
// from a real server, by route, and records each request it gets.
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";

const RECORDED_WEB = "http://localhost:3017";

export const FIXTURES = JSON.parse(readFileSync(new URL("./fixtures.json", import.meta.url), "utf8"));

/** A recorded response by name, with body changes merged into an object body. */
export function recorded(name, changes, server = "forgejo17") {
  const { status, body } = FIXTURES[server][name];
  return { status, body: changes === undefined ? body : Array.isArray(body) ? changes : { ...body, ...changes } };
}

/**
 * routes: [method, path regex, response or (request) => response] in order; the
 * first match answers. A response is { status, body } or a list served in turn.
 */
export async function fakeForgejo(routes) {
  const calls = [];
  const served = new Map();
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    const call = { method: req.method, path: req.url, auth: req.headers.authorization ?? null, type: req.headers["content-type"] ?? "", raw };
    try {
      call.body = JSON.parse(raw.toString("utf8"));
    } catch {}
    calls.push(call);
    const index = routes.findIndex(([method, path]) => method === req.method && path.test(req.url));
    if (index < 0) {
      res.writeHead(599, { "content-type": "application/json" });
      return res.end(JSON.stringify({ message: `fake forgejo: no route for ${req.method} ${req.url}` }));
    }
    const answer = typeof routes[index][2] === "function" ? routes[index][2](call) : routes[index][2];
    const turn = served.get(index) ?? 0;
    served.set(index, turn + 1);
    const { status, body } = Array.isArray(answer) ? answer[Math.min(turn, answer.length - 1)] : answer;
    const text = body === null || body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
    res.writeHead(status, { "content-type": typeof body === "string" ? "text/plain" : "application/json" });
    res.end(text.replaceAll(RECORDED_WEB, web));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const host = `127.0.0.1:${server.address().port}`;
  const web = `http://${host}`;
  return { host, web, calls, close: () => new Promise((resolve) => server.close(resolve)) };
}

const run = promisify(execFile);

/** A git checkout whose origin is owner/repo on the fake server, with the forge key set to forgejo. */
export function checkout(root, fake, { origin = "forge/fixture", upstream, branch = "main", config = true } = {}) {
  const dir = mkdtempSync(join(root, "repo-"));
  const git = (...args) => run("git", ["-C", dir, ...args]);
  return (async () => {
    await run("git", ["init", "-q", `--initial-branch=${branch}`, dir]);
    if (origin) await git("remote", "add", "origin", `${fake.web}/${origin}.git`);
    if (upstream) await git("remote", "add", "upstream", `${fake.web}/${upstream}.git`);
    if (config) {
      mkdirSync(join(dir, ".agents"));
      writeFileSync(join(dir, ".agents", "pdstack.json"), JSON.stringify({ forge: { type: "forgejo", host: fake.host } }));
    }
    return dir;
  })();
}

export async function runNode(script, argv, { cwd, env = {}, input } = {}) {
  const child = execFile(process.execPath, [script, ...argv], { cwd, encoding: "utf8", env: { ...process.env, HOME: cwd, FORGEJO_TOKEN: "test-token", ...env } }, () => {});
  if (input !== undefined) child.stdin.end(input);
  else child.stdin.end();
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  const status = await new Promise((resolve) => child.on("close", resolve));
  return { out, err, status };
}

