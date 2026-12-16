# Asking the user for a decision

Read this before you put a decision to the user. This file wins over a skill that names `AskUserQuestion`. In a worker, put the decision in your report to your parent, per `worker.md`. The parent asks the user. The user must be able to decide from the question alone, without a scroll back or a follow-up question, and must see every open question at once.

## What to ask

Ask only the part that only the user owns: a product or preference call, a consent, an irreversible action, or access you lack. Settle the rest yourself. Run a prototype, read the code, or measure. A fact you found is a statement in the lead, not a question.

Find every open decision first, then ask them together in one batch. Order them so that each answer comes before the questions that depend on it.

## Pick the form

- **Chat reply** is the default.
- **Decision page** is for a heavy decision: 3 or more questions, or a question whose options need examples to compare.

Use the same parts in both forms: the lead, then the questions.

## The lead

Give each part one or two sentences:

1. **Now**: the goal and where the work stands.
2. **Impact**: how serious the problem is, and which quality it touches, for example privacy, reliability, speed, or cost.
3. **You will notice**: what the user will notice, gain, or lose. If nothing changes for the user, say so.
4. **How this fits**: what the project does now, related work that is open or merged, and earlier choices of the user that an option keeps or reverses. Name a reversed choice in its own question.

If the options differ on two or more qualities, add a tradeoff table. Use one row per option, named by its label in a few words, and one column per quality. Name each quality so that more is better, for example "save cost" and "easy to undo". Give each cell `high`, `medium`, or `low` and a few words. Use only the columns that show a difference.

## Each question

- Ask one decision per question, and end it with a question mark.
- Give it a short label of 12 characters or fewer, for example `Retry rule`.
- Give 2 or 3 options, lettered A, B, C. Use 4 only when the work weighed 4. Every option must be one you would build.
- Mark exactly one option **Recommended**, and give the reason in a few words.
- If one option is what the project does now, mark it **current**.
- For each option, say what it does, what it gives the user, and what it costs. On a page, this is the option's `description`, and the reason for the recommendation goes there too.
- When the shape of an option is the decision, show it as an example: a code snippet, a config block, an ASCII mockup, or sample output. Give every option of that question an example of the same kind, about 15 lines or fewer.

## Chat reply

Put the decision block at the end of the reply, after everything else, under the bold line **Your call**. Write each question as a numbered bold line with its label, and its options as lettered items, with examples in code blocks. End with one line that tells the user how to answer, for example "Reply with 1A, 2B, and any comments."

## Decision page

1. If the file at `git rev-parse --git-path info/exclude` has no `.audit/` line, add one. Then write the lead and questions to `.audit/decisions/<slug>/spec.json` in this shape. A field with `?` is optional.

   ```text
   title
   lead: { now, impact, notice, fits? }
   tradeoff?: { qualities: [name], rows: [{ option, cells: [{ level: high|medium|low, note? }] }] }
   questions: [{ id (kebab-case), chip (12 characters or fewer), question, why?,
                 options: [{ label, description, recommended?, current?, example? }] }]
   ```
2. Run `node <this skill's folder>/scripts/decision-page.mjs <spec.json> <out-dir>`. If it prints errors, fix the fields they name and run it again.
3. For `<out-dir>`, use `<pages folder>/<slug>/`, with the pages folder that the user's instructions name, and give the user its URL. If no folder is named, use `.audit/decisions/<slug>/` and give the file path.
4. If the page went to the pages folder, run `curl -s <pages-folder URL>/<slug>/api/thread`. If the output contains `"live":true`, run `node <this skill's folder>/scripts/decision-page.mjs wait '<out-dir>'` as a background command, and keep working. It exits and wakes you when the user sends from the page, and it prints what they sent. If the output does not contain `"live":true`, do not start `wait`. When the user decides outside the page, or says that the decision no longer applies, stop the `wait`.
5. On wake, act on answers per "After the answer", and say on the page what you will do next. Answer a chat message on the page too. Send each reply with the `reply` command that `wait` printed. It passes the text on stdin in a quoted heredoc. Use the delimiter that `wait` printed, which is new on each run, so that no line of your text can end the heredoc. Never put the text in an argument.

   ```sh
   node '<script path>' reply '<out-dir>' <<'DECISION_PAGE_<8 hex characters>'
   <text>
   DECISION_PAGE_<8 hex characters>
   ```

   Then run `wait` again in the background.
6. End the reply with the **Your call** line, the page link, the question labels, and your picks. Then say: "Pick your answers on the page and press **Send answers**, or ask me something in the chat box there. If the page shows no Send answers button, press **Copy answers** and paste the result here."

The page shows Send answers and the chat box only when `decision-page.mjs serve <pages folder>` serves it. It replaces a plain static server on the same port, and serves every other file in the folder too. It answers only requests for `localhost`, `127.0.0.1`, `[::1]`, and names that end in `.ts.net`, so Tailscale serve needs no extra flag. To reach it by another name, add `--allow-host <name>` for each name.

## While a decision is open

A decision that has no answer stays open. End each later reply with a **Still your call** line for each open decision: its label, your pick, and the page link if there is one. Keep working on the rest of the task meanwhile. A decision becomes closed only when the user answers it or says that it no longer applies.

## After the answer

Act on the answer at once. Do not ask the same question again. If an answer leaves a question open, ask only that question, and quote the words of the user that left it open.
