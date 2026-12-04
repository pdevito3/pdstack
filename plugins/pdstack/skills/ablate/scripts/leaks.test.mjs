import assert from "node:assert/strict";
import { test } from "node:test";
import { leaks, loaded } from "./leaks.mjs";

const use = (name, input) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });

test("a read or a shell command outside the clone is a leak, one inside is not", () => {
  const jsonl = [
    use("Read", { file_path: "/private/tmp/r1/src/a.ts" }),
    use("Bash", { command: "ls /tmp/r1 && cat /dev/null" }),
    use("Read", { file_path: "/Users/me/repos/app/.audit/ablate/prereg.md" }),
    use("Bash", { command: "cd ~/repos/app && git log" }),
    use("Grep", { pattern: "x", path: "/tmp/r2" }),
  ].join("\n");
  assert.deepEqual(leaks(jsonl, "/tmp/r1"), ["Read\t/Users/me/repos/app/.audit/ablate/prereg.md", "Bash\t~/repos/app", "Grep\t/tmp/r2"]);
});

test("the init record names the loaded skills and plugins, and the result record counts permission denials", () => {
  const init = JSON.stringify({ type: "system", subtype: "init", skills: ["run"], plugins: [{ name: "pdstack", path: "/x" }] });
  const result = JSON.stringify({ type: "result", permission_denials: [{ tool_name: "Write" }, { tool_name: "Bash" }] });
  assert.deepEqual(loaded(`not json\n${init}\n${result}`), { skills: ["run"], plugins: ["pdstack"], denied: 2 });
  assert.equal(loaded(use("Read", { file_path: "/a" })), null);
});
