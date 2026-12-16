import { describe, it } from "node:test";
import { expect } from "./expect.test-helper.mjs";
import { betweenJobsCheck } from "./check-suites.mjs";
import { main, parseArgs } from "./cli.mjs";
import { WatchDeadline } from "./deadline.mjs";
import { fakeReader } from "./fakes.test-helper.mjs";
import { unsettledSuiteChecks } from "./github.mjs";

const silentIo = { stdout: () => {}, stderr: () => {} };

it("resets consecutive timestamp errors after a healthy pending poll", async () => {
  const observedAt = "2026-07-26T00:00:00.000Z";
  const suite = { id: 1, status: "in_progress" };
  const runs = [
    { status: "completed" },
    { status: "completed", completed_at: observedAt },
    { status: "in_progress", started_at: "invalid" },
  ];
  const reader = fakeReader();
  reader.unsettledSuites = async () => {
    // On the fourth poll the suite has settled, leaving the passing check.
    const run = runs.shift();
    const pending = run
      ? betweenJobsCheck(suite, [{ check_runs: [run] }], Date.parse(observedAt))
      : null;
    return { checks: pending ? [pending] : [], queuedWithoutRuns: [] };
  };

  const verdicts = [];
  const code = await main(["--max-query-errors", "2"], {
    reader,
    deadline: new WatchDeadline(0, () => 0),
    clock: { now: () => 0, observedAt: () => observedAt, async sleep() {} },
    stdout: (line) => verdicts.push(JSON.parse(line)),
    stderr: silentIo.stderr,
  });

  expect(verdicts).toMatchObject([
    {
      kind: "RETRY",
      consecutiveFailures: 1,
      failure: { detail: expect.stringContaining("completed_at") },
    },
    { kind: "WAITING" },
    {
      kind: "RETRY",
      consecutiveFailures: 1,
      failure: { detail: expect.stringContaining("started_at") },
    },
    { kind: "READY" },
  ]);
  expect(code).toBe(0);
});

describe("watching a head without checks after an earlier commit passed", () => {
  for (const [label, facts, exitCode, kinds, blocker] of [
    [
      "CONFLICTING",
      { mergeable: "CONFLICTING" },
      2,
      ["BLOCKER"],
      "merge-conflicts",
    ],
    [
      "DIRTY",
      { mergeable: "UNKNOWN", mergeStateStatus: "DIRTY" },
      2,
      ["BLOCKER"],
      "merge-conflicts",
    ],
    [
      "MERGEABLE",
      { mergeable: "MERGEABLE" },
      7,
      ["RETRY", "BLOCKER"],
      "status-query",
    ],
  ])
    it(`uses the correct verdict for ${label}`, async () => {
      const stdout = [];
      const runtime = {
        reader: fakeReader({
          facts,
          fastPath: { kind: "none-reported" },
          rollupPages: [{ kind: "no-rollup" }],
          commitRollups: [
            { oid: "earlier", state: "SUCCESS" },
            { oid: "head", state: null },
          ],
        }),
        deadline: new WatchDeadline(0, () => 0),
        clock: {
          now: () => 0,
          observedAt: () => "2026-07-26T00:00:00.000Z",
          async sleep() {},
        },
        stdout: (text) => stdout.push(text),
        stderr: () => {},
      };
      const code = await main(
        [
          "--owner",
          "owner",
          "--repo",
          "repo",
          "--pr",
          "1",
          "--max-query-errors",
          "2",
        ],
        runtime
      );
      expect(code).toBe(exitCode);
      const verdicts = stdout.map((line) => JSON.parse(line));
      expect(verdicts.map((verdict) => verdict.kind)).toEqual([...kinds]);
      expect(verdicts.at(-1)).toMatchObject({
        terminal: true,
        exitCode,
        blocker: { kind: blocker },
      });
    });
});

describe("--head", () => {
  const usage = async (argv) => {
    const stderr = [];
    const runtime = {
      reader: fakeReader(),
      deadline: new WatchDeadline(0, () => 0),
      clock: {
        now: () => 0,
        observedAt: () => "2026-07-26T00:00:00.000Z",
        async sleep() {},
      },
      stdout: () => {},
      stderr: (text) => stderr.push(text),
    };
    return { code: await main(argv, runtime), stderr: stderr.join("") };
  };

  it("passes the pushed commit to the polling options in lower case", () => {
    expect(
      parseArgs(["--head", "ABCDEF1"], silentIo).polling.expectedHead
    ).toBe("abcdef1");
    expect(parseArgs([], silentIo).polling.expectedHead).toBeUndefined();
  });

  it("rejects a value that is not a commit SHA as usage", async () => {
    for (const value of ["", "abc12", "HEAD", "abcdefg", "a".repeat(41)]) {
      const { code, stderr } = await usage(["--head", value]);
      expect(code).toBe(64);
      expect(stderr).toContain("commit SHA");
    }
  });

  it("rejects --head with a stack, which has one head per PR", async () => {
    for (const mode of ["--stack", "--queued-stack"]) {
      const { code, stderr } = await usage(["--head", "abcdef1", mode]);
      expect(code).toBe(64);
      expect(stderr).toContain("--head watches one PR");
    }
  });
});

describe("--expect-app", () => {
  it("collects each named app into the polling options", () => {
    expect(
      parseArgs(
        ["--expect-app", "azure-pipelines", "--expect-app", "circleci-checks"],
        silentIo
      ).polling.expectedApps
    ).toEqual(["azure-pipelines", "circleci-checks"]);
    expect(parseArgs([], silentIo).polling.expectedApps).toBeUndefined();
  });

  it("rejects a value that is not a GitHub App slug as usage", async () => {
    for (const value of ["", "Azure Pipelines", "azure_pipelines", "-azure"]) {
      const stderr = [];
      const runtime = {
        reader: fakeReader(),
        deadline: new WatchDeadline(0, () => 0),
        clock: {
          now: () => 0,
          observedAt: () => "2026-07-26T00:00:00.000Z",
          async sleep() {},
        },
        stdout: () => {},
        stderr: (text) => stderr.push(text),
      };
      expect(await main(["--expect-app", value], runtime)).toBe(64);
      expect(stderr.join("")).toContain("a GitHub App slug");
    }
  });

  it("names the uncounted apps and the flag in the pretty READY lines", async () => {
    const reader = fakeReader({
      facts: { reviewDecision: null },
    });
    reader.unsettledSuites = async (_context, head, checksRead, expectedApps) =>
      unsettledSuiteChecks(
        [
          {
            total_count: 1,
            check_suites: [
              {
                head_sha: head,
                status: "queued",
                conclusion: null,
                app: { slug: "azure-pipelines", name: "Azure Pipelines" },
                latest_check_runs_count: 0,
              },
            ],
          },
        ],
        head,
        checksRead,
        expectedApps
      );
    const stdout = [];
    const runtime = {
      reader,
      deadline: new WatchDeadline(0, () => 0),
      clock: {
        now: () => 0,
        observedAt: () => "2026-07-26T00:00:00.000Z",
        async sleep() {
          throw new Error("test unexpectedly slept");
        },
      },
      stdout: (text) => stdout.push(text),
      stderr: () => {},
    };
    expect(
      await main(
        ["--owner", "owner", "--repo", "repo", "--pr", "1", "--pretty"],
        runtime
      )
    ).toBe(0);
    expect(stdout.join("")).toContain(
      "\nqueuedWithoutRuns=Azure Pipelines (azure-pipelines)\nnote=these apps queued a check suite and started no runs, so they were not counted; if one runs CI for this repository, rerun with --expect-app <slug>\n"
    );
  });
});
