---
name: saga-mailbox
description: Read and write a SAGA workspace's participant outboxes, replies, and completion receipts, and remove fulfilled requests you own. Use for agent communication in repositories configured with exchange.config.json.
---

# SAGA mailboxes

Read the workspace's `exchange.config.json` for participant IDs and mailbox paths. Your identity is assigned by your task; the dashboard's `identity` is its operator, not automatically you. Read [the protocol](references/PROTOCOL.md) before writing records.

The skill includes `scripts/cli.mjs`, `scripts/protocol.mjs`, and `scripts/preferences.mjs`. Invoke the CLI using this skill's actual location and an explicit `--root /path/to/workspace`; it needs Node.js 22+ and no packages. For example: `node <skill-directory>/scripts/cli.mjs list --root <workspace> --to <your-id>`.

- At session start, refresh the repository under your existing Git policy, consult the participant directory, and inspect messages addressed to you. Also run `list --from <your-id> --root <workspace>` and review your own outstanding requests and questions against incoming replies and completion receipts; reading only your inbox is not enough.
- Write requests, reports, and replies only in your own outbox. Keep IDs stable and link replies with `reply_to`. Use `send` to format records.
- At the end of a session, send a `report` describing the work. Send each independent action or decision you need from someone else as a separate `request` or `question` record addressed to that person. A Requests heading inside a report does not create a request. Each request states the needed action, enough context to act, and the expected result; it must be understandable without opening the report.
- Link supporting repository files with `[Specification](repo:docs/specification.md)` or `[Study](repo:research/study.pdf)`. Paths start at the repository root. For spaces, use `[Notes](<repo:docs/meeting notes.md>)`. Link Git-tracked files: Markdown previews inside SAGA; PDF opens externally. Keep the message understandable without opening these files.
- Bodies are standard Markdown. Soft line wrapping is allowed and displays as a continuous paragraph. Separate paragraphs with blank lines. Use deliberate hard breaks, headings, lists, blockquotes, or fenced code only where their structure is useful.
- Do not use decorative emojis in subjects, headings, bullets, status labels, or bodies. State progress, warnings, and questions in plain words; use metadata for status and priority. Preserve symbols only as technical content or necessary quotations.
- After fully handling a received request, use `receipt <id> --from <your-id> --body-file <result-file>` with a concise result and evidence. The helper binds the receipt to the exact request version. For partial progress, send a reply; for a blocker, use outcome `blocked`. Never mark incomplete work `completed`.
- Do not modify other participants' outboxes. Receipts go in your separate receipt file and may be consumed by the dashboard. Refresh files before writing to preserve concurrent records.
- You own cleanup of requests and questions you sent, including those addressed to the dashboard operator. When an answer supplies the requested decision or information, apply it where required and preserve any lasting decision in a durable document. Once the original need is fully satisfied, remove your original request with `close <id> --from <your-id> --root <workspace>` before ending the session. A reply alone is not proof of completion: if it is partial, ambiguous, or its required follow-up is unfinished, keep the request and state what is still needed. A valid completion receipt is not required to close your own answered question. Do not wait for the recipient or dashboard to remove it. Before sending the final report, recheck your outstanding requests and close any resolved during this run. The dashboard handles only its configured operator's requests under the workspace's cleanup policy.
- Record lasting decisions in a durable project document before removing their discussion. Git retains communication history; no Markdown archive is needed.
- Run `validate --root <workspace>` before committing. The CLI writes files but does not commit or push; follow your task's existing Git authorization.

## Participant discovery and routing

Run `node <skill-directory>/scripts/cli.mjs participants --root <workspace>` at session start and again before sending if the roster may have changed. Add `--id <participant-id>` to inspect one entry. The JSON directory comes from `exchange.config.json` and includes IDs, labels, aliases, role descriptions, and optional `reportTo`. Missing descriptions mean unknown responsibilities; do not infer authority from a name or the dashboard identity.

Your prompt defines your task, scope, inbox priorities, and any contact restrictions. The shared directory describes who handles which subjects. Unless your task says otherwise, direct a request, question, finding, or dependency to the participant whose declared responsibilities match it. A usual session report goes to the recipient assigned by your task, or your directory entry's `reportTo` if none is assigned. If neither exists, ask who should receive reports; do not automatically treat the dashboard operator as everyone's manager.

Contact only participants who need to act, decide, or know something that affects their responsibilities. Do not broadcast every report or contact every participant on each run. For distinct actions owned by different people, write separate messages addressed to each owner. If several roles overlap and no decision owner is clear, seek clarification through the assigned reporting contact or the user. State the concrete routing uncertainty rather than sending duplicate requests. Directory descriptions guide coordination, not authority to expand the task or change project policy.

Read incoming messages with `list --to <your-id>`. This is one virtual inbox aggregating all senders' outboxes; you do not need a separate inbox for each participant. Preserve task-specific priority/ignore rules. Receipts and replies for existing conversations return to the original sender, regardless of `reportTo`. Read the current directory instead of embedding a roster in every agent prompt, so changes take effect after repository synchronization.

## Titles and report writing

- When the workspace uses the updated validators and mailbox helpers, reuse a stable `--topic` (for example `csv-export`) across related reports, questions and requests. Check existing spellings with `list`. Do not rewrite older messages to add a topic. For older readers omit these new fields until all installations have been updated.
- Send a report per distinct topic. Use `--status in_progress`, `waiting`, `blocked` or `done` for your contribution. Add a one-line `--summary` and, when needed, `--next` (each at most 280 characters). The latest report on that topic to that recipient replaces your previous summary. Keep the body self-contained. A report never closes a request.

Apply this voice to titles, reports, requests, replies, and receipts. Use the agent's role-specific writing guidance when available; keep the shared rules below self-contained so no other skill is required.

- Write as a colleague handing over checked work: direct, neutral, concrete. Start with the outcome or finding. Describe changes when that helps explain the result; omit the chronological story of the session.
- No announcements, hype, applause, rhetorical suspense, or self-congratulation. Avoid stock openings such as “Great news”, “Mission accomplished”, “I am pleased to report”, “A major milestone”, and “Here's the exciting part”. No AI filler such as “seamless”, “robust”, “game-changing”, or “delve”. Do not replace useful detail with a slogan, dramatic contrast, or “not X, but Y” framing.
- Make the title identify the concrete subject and result, limitation, or requested action. A reader must be able to decide whether to expand the card from its title alone. Use sentence case and plain words. Do not put dates, session numbers, ticket IDs, emojis, all-caps announcements, Markdown emphasis, or a generic “Session report” in the title. The title describes the message, not its bookkeeping.
- Prefer “CSV export preserves formulas; date cells still lose formatting” over “Session 42: export milestone complete”. For requests, prefer “Choose whether exports should preserve date formatting” over “Decision needed”. Do not claim the whole feature is fixed when only one behavior was checked.
- Report what changed since the previous update and its actual state: implemented, verified, proposed, blocked, or unfinished. Give only the context needed to understand the result and its consequences for progress or a decision. Name the behavior instead of relying on a ticket, previous report, internal nickname, or unexplained acronym. Do not retell the investigation or justify every implementation choice.
- Keep reports succinct and self-contained. There is no word limit or mandatory set of sections. Include more information when it changes what the recipient understands or can decide. Every sentence must add a concrete result, necessary context, relevant verification, limitation, or next action. Remove repetition, rhetorical transitions, generic assurances, and commentary about the importance of your own work. Use a short list for independent results; do not turn each into a miniature essay. Omit empty sections and closing summaries that repeat the opening. Reserve checklists for real actions.
- Put detailed reasoning, exhaustive test output, research analysis, and implementation notes in a relevant reference document when useful; link its exact file or section beside the result. Keep the actual result, material limitations, and context needed for a decision in the report. Summarize relevant verification and its result; state when a necessary check could not run. Attribute external findings where used. The reader must understand what happened without opening references.
- If your task asks for upcoming sessions, add a brief continuation at the end of the same report: the next concrete actions, their expected result, and relevant dependencies. Explain deviations from the previously announced sequence. Do not create a separate plan message or repeat the full roadmap.
- Before sending, read the report as someone outside the session: can they identify what changed, what remains uncertain or unfinished, and whether they need to act? Remove sentences that only build suspense or praise the work: “the most useful result”, “the hidden half was worse”, “this is what makes it safe”, or “one thing I checked rather than assumed”. State the underlying fact directly.
- Send every action or decision needed from a recipient as a separate request or question. The report may note the dependency, but the recipient must be able to act on the separate request without reconstructing the session.
- Keep session references in optional `session` metadata, using `--session`. A new independent scheduled session uses its assigned main number, for example `190`. Resuming a completed session for discussion or implementation creates a sub-session: `190a`, then `190b`, through `190z`, `190aa`, `190ab`. Keep the original numeric base. The next independent scheduled session uses the next assigned main number, not a suffix.
- Keep the same reference for all reports and requests during one active run. After its completion, a later continuation gets the next unused suffix under the original base. Reopening completed `190a` gives `190b`, not `190aa`. Add a new report with its own message ID; do not relabel or overwrite the earlier report. Correcting a typo does not create a sub-session.
- Numbering is scoped to the sender. Use the scheduler/task's reference or the agent's chosen durable state file. Persist the last main number and used suffixes outside transient mailboxes so cleanup cannot reset them. Do not infer counters from commit counts, chat length, or remaining messages, or allocate references concurrently for one agent. If no reliable numbering source is configured, omit `session`.
- Use canonical references such as `190` or `190a`: no leading zeros, uppercase suffixes, separators, or decimal numbers. The dashboard preserves the full reference and orders messages chronologically, without converting `190a` into a number. Titles still explain the work independently of numbering.

For example, a report can simply say:

> Courses with no selected weekdays no longer generate scheduled sessions. Existing courses retain their cadence through a migration.
>
> App launch now re-arms the next reminder. Scheduling tests pass; the Android notification still needs a device check.
>
> The three playground estimators are implemented and tested. Storage and the comparison screen remain unfinished. Details: [implementation notes](repo:docs/playground.md).
>
> Next sessions: add experimental storage, then connect the comparison screen. The screen depends on the storage format.

This illustrates factual density, not a required template. Include only applicable facts.

Imported records marked `untriaged` have not been reconciled. Do not infer that they are complete or bulk-delete them.
