import assert from "node:assert/strict";
import { test } from "node:test";
import { ADMISSION_RULES, BYTES_CAP, FILE_CAP, planRunbook } from "./plan-runbook.mjs";

const encode = (text) => new TextEncoder().encode(text);
const decode = (bytes) => new TextDecoder().decode(bytes);
const file = (path, text) => ({ path, kind: "file", bytes: encode(text) });
const skill = (name, body = "") => `---\nname: ${name}\ndescription: Does ${name}.\n---\n${body}`;

function valid() {
  return {
    version: "1.2.3",
    config: {
      sectionsFrom: "adapters/infinitary",
      manifest: {
        id: "pdstack",
        name: "pdstack",
        description: "d",
        author: "Paul DeVito",
        firstmate: "guide.md",
        crew: [{ file: "crew/fix.md", when: { kind: ["fix"], place: ["project"] } }],
      },
      skills: {
        tdd: ["plugins/pdstack/skills/tdd"],
        "pdstack-stack-packs": ["adapters/infinitary/stack-packs", "plugins/pdstack/packs"],
      },
    },
    files: [
      file("adapters/infinitary/guide.md", "# guide\n"),
      file("adapters/infinitary/crew/fix.md", "Read [tdd](../../../plugins/pdstack/skills/tdd/SKILL.md#workflow) and {{tool:report}}.\n"),
      file("adapters/infinitary/stack-packs/SKILL.md", skill("pdstack-stack-packs")),
      file("plugins/pdstack/packs/react/standards.md", "# react\n"),
      file("plugins/pdstack/skills/tdd/SKILL.md", skill("tdd", "See [packs](../pdstack-stack-packs/SKILL.md) and [web](https://example.com).\n")),
      file("plugins/pdstack/skills/merge-risk/SKILL.md", skill("merge-risk")),
      file("README.md", "# readme\n"),
    ],
  };
}

function seeded(mutate) {
  const input = valid();
  mutate(input);
  return input;
}

const addSkillFile = (input, path, text) => input.files.push(file(`plugins/pdstack/skills/tdd/${path}`, text));

const BAD_INPUTS = {
  source: (input) => {
    input.config.skills.missing = ["plugins/pdstack/skills/missing"];
  },
  "manifest-schema": (input) => {
    input.config.manifest.crew[0].when.kinds = ["fix"];
  },
  id: (input) => {
    input.config.manifest.id = "PD Stack";
  },
  name: (input) => {
    input.config.manifest.name = "";
  },
  author: (input) => {
    delete input.config.manifest.author;
  },
  version: (input) => {
    input.version = "";
  },
  "unique-paths": (input) => {
    input.files.push(file("plugins/pdstack/packs/SKILL.md", skill("pdstack-stack-packs")));
  },
  symlink: (input) => {
    input.files.push({ path: "plugins/pdstack/skills/tdd/link.md", kind: "symlink" });
  },
  extension: (input) => addSkillFile(input, "scripts/signals.mjs", "export {};\n"),
  "file-count": (input) => {
    for (let index = 0; index < FILE_CAP; index++) addSkillFile(input, `notes/${index}.md`, "n\n");
  },
  "total-bytes": (input) => addSkillFile(input, "big.txt", "x".repeat(BYTES_CAP + 1)),
  "section-path": (input) => {
    input.config.manifest.crew.push({ file: "../escape.md" });
    input.files.push(file("adapters/escape.md", "escape\n"));
  },
  "section-text": (input) => {
    input.config.manifest.crew.push({ file: "crew/object.json" });
    input.files.push(file("adapters/infinitary/crew/object.json", '{"text": "not a string"}'));
  },
  "tool-placeholder": (input) => addSkillFile(input, "more.md", "Call {{tool:report_typo}}.\n"),
  "skill-folder": (input) => {
    input.files.find((entry) => entry.path === "plugins/pdstack/skills/tdd/SKILL.md").bytes = encode(skill("other"));
  },
  link: (input) => addSkillFile(input, "more.md", "See [merge risk](../merge-risk/SKILL.md).\n"),
};

test("a valid repo plans the runbook files with the manifest, sections, skills, and rewritten links", () => {
  const { files, refusals } = planRunbook(valid());
  assert.equal(refusals, undefined);
  assert.deepEqual([...files.keys()].sort(), [
    "crew/fix.md",
    "guide.md",
    "runbook.json",
    "skills/pdstack-stack-packs/SKILL.md",
    "skills/pdstack-stack-packs/react/standards.md",
    "skills/tdd/SKILL.md",
  ]);
  assert.deepEqual(JSON.parse(decode(files.get("runbook.json"))), {
    id: "pdstack",
    name: "pdstack",
    description: "d",
    author: "Paul DeVito",
    firstmate: "guide.md",
    crew: [{ file: "crew/fix.md", when: { kind: ["fix"], place: ["project"] } }],
    version: "1.2.3",
    skills: "skills",
  });
  assert.equal(decode(files.get("crew/fix.md")), "Read [tdd](../skills/tdd/SKILL.md#workflow) and {{tool:report}}.\n");
  assert.match(decode(files.get("skills/tdd/SKILL.md")), /\[packs\]\(\.\.\/pdstack-stack-packs\/SKILL\.md\) and \[web\]\(https:\/\/example\.com\)/);
});

for (const rule of ADMISSION_RULES) {
  test(`rule ${rule.id} refuses its seeded bad input: ${rule.rule}`, () => {
    const bad = BAD_INPUTS[rule.id];
    assert.ok(bad, `rule ${rule.id} has no seeded bad input`);
    const { files, refusals } = planRunbook(seeded(bad));
    assert.equal(files, undefined);
    assert.ok(refusals.length > 0);
    assert.deepEqual(refusals.filter((refusal) => !refusal.startsWith(`${rule.id}: `)), []);
  });
}

const SCHEMA_BREAKS = {
  "a missing description": (input) => delete input.config.manifest.description,
  "a selector that is not a list": (input) => (input.config.manifest.crew[0].when.kind = "fix"),
  "a place outside project and personal": (input) => (input.config.manifest.crew[0].when.place = ["Project"]),
  "a crew section with no file": (input) => input.config.manifest.crew.push({ when: { kind: ["plan"] } }),
  "a parts folder the build does not ship": (input) => (input.config.manifest.parts = "parts"),
};

for (const [name, mutate] of Object.entries(SCHEMA_BREAKS)) {
  test(`manifest-schema refuses ${name}`, () => {
    const { refusals } = planRunbook(seeded(mutate));
    assert.ok(refusals?.some((refusal) => refusal.startsWith("manifest-schema: ")), String(refusals));
  });
}

const ID_BREAKS = {
  "an id that starts with a digit": "9lives",
  "an id over 48 characters": `p${"d".repeat(48)}`,
  "the id of a built-in runbook": "testing",
  "the id of an app panel": "now",
};

for (const [name, id] of Object.entries(ID_BREAKS)) {
  test(`id refuses ${name}`, () => {
    const { refusals } = planRunbook(seeded((input) => (input.config.manifest.id = id)));
    assert.deepEqual(refusals?.map((refusal) => refusal.split(":")[0]), ["id"]);
  });
}

test("tool placeholders are checked in skill Markdown with an uppercase extension", () => {
  const { refusals } = planRunbook(seeded((input) => addSkillFile(input, "NOTES.MD", "Call {{tool:nope}}.\n")));
  assert.deepEqual(refusals, ["tool-placeholder: skills/tdd/NOTES.MD uses unknown {{tool:nope}}"]);
});

test("links keep their encoding, and code samples are not links", () => {
  const text = "See [a](a%20b.md), `handlers[type](event)` and\n```ts\nmap[key](value)\n```\n";
  const { files, refusals } = planRunbook(
    seeded((input) => {
      addSkillFile(input, "a b.md", "a\n");
      addSkillFile(input, "more.md", text);
    }),
  );
  assert.equal(refusals, undefined);
  assert.equal(decode(files.get("skills/tdd/more.md")), text);
});

test("a link whose text holds a code span is rewritten", () => {
  const sourceOf = (input, path) => input.files.find((entry) => entry.path === path);
  const { files } = planRunbook(seeded((input) => (sourceOf(input, "adapters/infinitary/guide.md").bytes = encode("Read [`tdd`](../../plugins/pdstack/skills/tdd/SKILL.md).\n"))));
  assert.equal(decode(files.get("guide.md")), "Read [`tdd`](skills/tdd/SKILL.md).\n");
});

test("the build owns the manifest's skills key", () => {
  const { files } = planRunbook(
    seeded((input) => {
      input.config.skills = {};
      input.config.manifest.skills = "skills";
      input.files.find((entry) => entry.path === "adapters/infinitary/crew/fix.md").bytes = encode("Fix it.\n");
    }),
  );
  assert.equal(JSON.parse(decode(files.get("runbook.json"))).skills, undefined);
});

test("a skill's Codex agents/openai.yaml stays out of the runbook", () => {
  const { files, refusals } = planRunbook(seeded((input) => addSkillFile(input, "agents/openai.yaml", "policy:\n  allow_implicit_invocation: false\n")));
  assert.equal(refusals, undefined);
  assert.equal(files.has("skills/tdd/agents/openai.yaml"), false);
});

test("a link with a malformed escape is refused, not thrown", () => {
  const { refusals } = planRunbook(seeded((input) => addSkillFile(input, "more.md", "See [pct](100%).\n")));
  assert.deepEqual(refusals, ["link: skills/tdd/more.md links to 100%, which is not in the runbook"]);
});

test("one file can be both the first-mate section and a crew section", () => {
  const { refusals } = planRunbook(seeded((input) => input.config.manifest.crew.push({ file: "guide.md", when: { kind: ["plan"] } })));
  assert.equal(refusals, undefined);
});

test("every seeded bad input belongs to a rule", () => {
  assert.deepEqual(Object.keys(BAD_INPUTS).sort(), ADMISSION_RULES.map((rule) => rule.id).sort());
});
