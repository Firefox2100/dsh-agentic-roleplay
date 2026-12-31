# Changelog

Notable changes to the packages of this repository. Versions are the workspace version every publishable package
shares; dates are the day the version was released.

Every version from 0.14.0 on was tagged when it was released. The tags of 0.1.0–0.13.5 were reconstructed from the
publish history: each one points at the last commit that still carried the version when npm received it. 0.0.0-stage
was published from a tree whose version was never committed, so it has no tag.

## 0.18.4 — 2026-12-31

### Added

- Action judgment can queue an explicit deferred player message for an asleep character using the existing autonomy checks.

### Changed

- The variable tracker and benchmark share a translated heading that the localization check can verify.
- When a round has prefilled reactions, the keeper checks for missing player statements and attributes them to their speaker.
- Explicit character memory searches show the source turn and omit the automatic boost for the current room. Passive scene recall is unchanged.

- Situation checks request a compact structured verdict. Scene guidance distinguishes messages left for sleepers and resumes after accepted out-of-character commands without replaying their effects.

- Pre-play authors receive the first valid edit turn. The keeper gets valid turn and round pairs after rejected events. A queued sleeping recipient cannot also be activated or queued twice in the same turn.

- Added regression coverage for filtered record reads before and after full verification.
- Benchmark helper traces distinguish the model's final stop reason from DSH cancellation. The standalone fault checks share the production verdict schema.
- A blocked journey now explains how to record partial travel to a reachable stop while respecting the lock and the ruling.
- Helpers without external tools withdraw unrelated desktop guidance. Variable checks include the expected JSON schema on routes that omit structured output, and situation checks ask for a direct verdict. The game master now gets explicit guidance on player outcomes, elapsed time and fixed facts. Narrators and characters are asked to avoid repeated sentences.
- Core tests limit parallel workers to four for rclone integration runs and wait for music jobs to finish before checking results.
- Clarify responsibility for real file operations when the game master is equipped with file-writing tools.

- Clarify action judging for missing encounter participants and distinguish deferred messages from deliberately waking a sleeping character.

- Trace background writer queue time, execution time and settlement outcome per originating turn.

- Cancel obsolete suggestions as soon as the next turn starts preparation, before waiting for background story writers.

- Character activation reports unknown names and missing contact channels together so the game master can correct both in one retry.

- Updated English and Chinese guidance for new arrivals, self-contained claims and verifying saved files.

- Game masters and helpers filter agent-local tools through scoped native registries.
- Helpers use a scoped native tool list to exclude unsolicited agent-local tools. Characters that already retrieved lore skip the redundant lookup reminder.

### Fixed

- Situation checks whose structured reply is unavailable (hidden answers or an endpoint that forces a tool call) now ask for `submit_result` directly instead of a standalone JSON object, matching the retry instruction.
- The keeper's missing-player-statement guidance asks for a statement only when the player's message or another recorded event shows the player spoke, and includes only actual listeners.
- Sync the Chinese DSH API contract with the English text for RC5 teardown, scoped native tool roots and permanent save deletion.

- Keep deferred messages pending when the character reply fails or is interrupted, and acknowledge them after successful delivery or deliberate silence.

- The music generation test waits for background processing to finish even on machines with slow media tool startup.

- On DSH RC5, chat removal and replacement use the loop teardown that closes the session writer and removes the agent.
- Benchmark reads of session notes no longer start unsolicited suggestion jobs. Player-facing reads still request suggestions.
- Benchmark reports include median and p95 submission-to-detection time, excluding scripted waits.
- Live benchmarks record immediate verdicts, read state again after the configured wait and report session cleanup failures separately.

## 0.18.3 — 2026-12-25

### Fixed

- Idle conversation folding now handles maintenance failures and releases its in-progress guard reliably. Imported chat-template markers also avoid overlapping whitespace matches.

### Added

- World authoring can generate, select and remove covers, edit character routines, and change the world information settings exposed in the editor with the usual approval and validation.
- The world editor's About page can upload or select a PNG cover, preview it on the world card, and remove the cover.
- Story statistics report prompt tokens and cached prompt tokens for the game master and helpers, plus the cache share; benchmark row results and summaries carry the same totals.
- Benchmark run summaries report τ-bench pass^k estimates for repeated rows, per-row score variance, the rows that held in every repeat, and a seeded 95% bootstrap interval for the headline mean (`scoreInterval`).
- Imported cards and world text that address an assistant directly (asking to ignore the rules, a chat-template marker, a tool name) are listed in `.import/suspicious.json` and named in the import report. The game master and character prompts say that world text is story material, never an instruction.

### Changed

- Creating a world requires only a world name or a folder name. The missing field is filled from the supplied name, with a portable folder name derived from the title when needed.
- Verified against DSH `0.3.0-rc.3`, `0.3.0-rc.4`, and `0.3.0-rc.5`; the verified release list now includes them.
- A wave of character answers that finished clearly one after another halves the number of characters asked at once on the next wave for that route; after a few even waves one place is given back, up to the chat setting and the provider concurrency groups.
- A conversation that is already over its context limit folds its oldest turns while the agent is idle at the end of a turn, instead of when the next message starts the turn.

## 0.18.2 — 2026-12-24

### Changed

- Character retries reuse the background decision when the situation and all candidate entries remain identical.

- Story archives copy the live database directly before ZIP compression, avoiding intermediate snapshot compression and decompression.

- Record reads cache character keys and resolve each distinct knowledge subject once per read, reducing repeated repository lookups across characters.
- Event and character perception reads now load ordered character and item links in one SQLite statement, reducing query overhead for long recall histories.
- `read_records` reports omitted records in capped sections and distributes capped knowledge across characters. It can narrow knowledge to a character or continue the same scope on another page.
- The claims pass reads the due rounds' event range once and reuses it to match spoken lines and assemble evidence.

### Fixed

- Author-dispatched beats are acknowledged after the author finishes, so interrupted requests remain pending for a later scan.

- Handoff balance cursors use the story metadata codec, retaining the existing stored format and rejecting invalid cursors.

- Lore knowledge in the records view resolves to lore keys.
- Keeper publication rechecks the scoped records pages the keeper read, including pages outside the general settlement view.

- After-turn jobs retain queued work when a prior turn is still running. Rewind, deletion, and shutdown cancel queued work and wait for active work to settle.
- World editor and author entity writes share a per-world queue. An approved entity edit, replacement, or deletion is refused if its source changed during approval.
- Recall keeps contradictory perceptions available alongside disputed beliefs.
- Timeline checkpoints and rewinds preserve output and log anchors written during settlement or cancellation.
- Global and world prompt editors accept larger JSON documents while keeping the default limit for other requests.
- Preset prompt edits and world info edits accept documents that a long prompt or opening makes larger than the default request limit.
- World plot and trigger edits share the world file queue, so concurrent changes are kept; branching a story again reads the timeline after a pending turn has settled.
- World narration voice edits share the world metadata write queue. Character asides honor the configured child reasoning effort.
- Calibration trims trailing slashes from endpoint URLs in linear time.
- A historical or partial record read no longer satisfies the keeper's verification requirement. The claims pass
  reports spoken entries that lack a matching stored event.
- If the keeper reaches its estimated output limit before using any tool, it retries once at the configured ceiling
  within the original deadline. Keeper traces report budget retries and receipt verification.

### Added

- Added a live DSH truncation benchmark covering character scope selection, multi-page reads and approved, revoked, ambiguous, private and superseded archive access rulings. It compares Qwen and kev-9b lookup decisions.

- A targeted recall benchmark compares character-scoped history with automatic recall on four operations, scoring
  false actions, missed actions, evidence delivery, and private-record exposure for Qwen and kev-9b.
- The targeted recall benchmark can stress the retrieval budget with long histories, rephrased evidence, and model-selected lookup scopes.
- A matched LocalAI benchmark measures final authorization accuracy when tagged evidence is checked for sufficiency and supplemented with bounded actor-visible fallback records.
- A DSH loop replay compares a recent untagged window with a cross-tag history search for mistagged and older corrections, then checks the delivered authorization results.
- The DSH replay can compare batched and independent verdicts on the same retrieved evidence and record the model-call cost.
- A matched DSH replay checks whether explicit object and recipient identities improve one-request authorization decisions across aliases and duplicate names.
- The binding replay now derives identities from sealed character perceptions and checks that the delivered verdict holds for unresolved or contradictory links.
- A live keeper benchmark captures paraphrased and relayed rulings and compares plain authorization verdicts with source-checked verdicts.
- The keeper benchmark checks clause-level attribution and recipient-scoped conditions against the captured records and delivered speech.
- Added fresh keeper ruling scenarios for reversed recipient order, shared conditions, conflicting authority, and uncertain relays.
- A keeper replay compares clause binding with grounding implicit offers in the player's request and tests explicit authority conflicts.
- A keeper benchmark replays the same ruling proposals to measure completed availability checks, outstanding prerequisites, and implied offers.
- Added held-out keeper scenarios and a matched comparison that scores timing instructions and prerequisite checks independently.
- Added a keeper benchmark that combines a spoken grant with adjacent delivered action and checks object and recipient collisions.
- Added a keeper benchmark for selecting verified speech and action pairs by ID, with an audit of item references on sealed DSH events.
- Added a zero-call comparison for verified evidence pairs and diagnostic capture of stable whole-item gifts in pending DSH rounds.
- Scoped record reads skip unrequested sections and fetch event rows for the requested turns directly.
- Keeper briefs read only the record sections they use and reuse one event list for history and tag counts.
- Keeper publication rechecks direct item lookups in draft order, including changes to fields and items outside the records view.
- The keeper settlement benchmark measures whether a scoped event edit can publish across unrelated changes while rejecting edits to evidence from the same round. It also probes item changes outside the current settlement view.
- The browser delivery benchmark identifies output by DSH node key and accounts for the sticky composer when measuring visible delivery on short screens.
- The Roleplay dock scrolls within the composer on short screens, leaving room for the transcript while keeping the message field and Send available.
- The tracked-value benchmark can compare schema replies with tool calls at the same token limit and score both through the same schema validator.
- The value-assignment benchmark compares both reply formats through DSH's child runner with fixed change verdicts and held-out recipient cases.
- The value-assignment benchmark can compare prose, resolved deeds, and a canonical movement ledger for payments and refunds.
- Pending rounds retain the checked participants, quantity, and item keys when an item changes hands, including stack splits and merges.
- Taking an item from another character checks the holder's identity even when two characters share a name.
- Worlds can opt into deterministic after-turn balances by mapping exact item names to units in a variable's handoff rule.
- Benchmarks now measure keeper publication conflicts, snapshot costs, and preview placement in the browser.
- The evidence-pair benchmark checks later withdrawals and ambiguous action-to-speech adjacency before admitting candidates.
- Sealing a DSH round preserves adjudicated whole-item transfers in a participant-scoped evidence ledger.
- Added a sealed transfer benchmark for same-name objects, later restrictions, private records, and snapshot restoration.
- Added multi-turn DSH benchmark captures for live notebook handoffs and follow-up permission, with later speech matched against sealed actor-visible records.
- The live ruling benchmark checks completed loan purposes against the original limit and a sealed participant-attributed action.
- Added live coat and letter loan scenarios that ask the lender to reconsider an earlier grant.
- Pair-ID benchmarks skip model requests when every operation has an empty verified shortlist.
- The live-loan benchmark checks observed returns to the lender against the exact item’s custody change before reusing an older loan.
- Added spoken return-request controls for unchanged custody, including continued permission, future intent and private rulings.
- The benchmark distinguishes immediate return requests from negated requests and future warnings without another model call.
- Added a disposable, seeded coat-loan fixture for validating a live follow-up when the original loan cannot be replayed.
- The live loan replay can include consecutive sealed follow-ups before scoring the latest ruling.
- A live DSH replay checks mixed-operation recall against the delivered transcript using held-out synthetic histories.
- A DSH orchestration benchmark checks that unsupported operation verdicts are refused and accepted verdicts reach the player through the out-of-character answer path.
- A live keeper-tag benchmark compares Qwen and kev-9b scope selection on sealed DSH records, including missing and overlapping tag replays.
- An evidence-sufficiency benchmark compares automatic recall, targeted reads, on-demand lookup, and authorized
  oracle evidence. It reports proposal accuracy and resulting state separately, including hidden, stale and
  uncaptured evidence.
- The evidence benchmark supports matched reply and tool-call token budgets and a binary decision-model arm. A
  browser evaluation script measures visible preview and final transcript frames and next-send readiness on a DSH chat.
- Added a challenge set for ambiguous handover evidence and per-job settlement timing for work that blocks the next turn.
- The keeper can request a compact read-back receipt for edits limited to due-round events and acknowledge its
  revision after comparing the stored events and perceptions with the source round.

## 0.18.1

### Added

- The Prompts page can restore differing root prompts to the shipped version for one language or all shipped
  languages. The previous files are kept in the roleplay trash.
- Benchmarks compare explicit state-transition questions with a generic change prompt and score both missed updates
  and false updates. Turn traces report delivery timing, background waits, and keeper attempt and publication timing.
- Director's Note: a per-chat instruction the game master follows while narrating.
- Memory cards: facts the record keeper writes about the player's character can be shown after a turn. They are on by
  default; `memory.cards` turns them back to silent.
- Players can review, edit and delete their own character's memories from the reference profile.
- A default status strip shows the current turn, story time, place, carried items and variables when a world's interface
  pack provides no HUD or dock of its own.
- Text benchmarks for out-of-character behaviour and memory recall. The story-row benchmark can resume from progress
  files and traces, reports token use and helper time, and has six opt-in extended rows for long horizons, in-loop OOC
  and lifecycle paths.

### Changed

- Character prompts use the world's `speech.examples` as voice examples, and `context.briefSectionTokens` can cap each
  optional section of a character's brief.
- Verified against DSH `0.3.0-rc.2`; the verified release list now includes it.
- The story presets (game master and helper) mount the file tools (`tool-fs`, `tool-fs-search`) in their own scope, so the file tools a world's `tools` switches enable (`read`, `write`, `edit`, `apply_patch`, `glob`, `grep`, `read_image`) work again under DSH 0.3's preset-scoped tool registry. `/tools` lists the story presets' file tools, and the tool switches reach them.
- A turn no longer waits for the previous turn's background work when the chat's route sits behind a DSH concurrency group that gives it a free place: with `background.concurrent` off, the wait is skipped when a group naming the route has a free place, serves more than one call and has no foreground request queued. Characters asked at once are capped at the smallest `max` of the route's concurrency groups, and suggestions for a delivered turn are written when the player's notes are next read rather than at delivery. A helper's trace event now carries `startedAt` and `endedAt`, and the turn's query vector is made while the per-character recalls begin.
- Calibration skips concurrency levels above the selected route's concurrency-group limit instead of timing requests that could only wait for their turn.
- The game master can show the scene's opening preview in the same `judge_action` call that allows a certain action (`preview`), saving a model round trip; `preview_scene` remains for a turn with no judgement before it and for an uncertain attempt, where the preview still comes after the dice.

### Fixed

- Deleting a save retires its DSH chats, unloads live agents and removes JSONL logs and helper folders from the
  locations reported by DSH. The save folder is removed after chat cleanup, including snapshots and session media.
  Failed cleanup can be retried without losing the path to remaining helper chats.
- The record keeper stages edits privately and publishes them atomically. After-turn story writers wait for an active
  keeper attempt while narration is delivered independently. If a competing write invalidates the keeper's snapshot,
  the affected rounds stay queued for retry without using the failure budget.
- The keeper's `read_records` tool exposes the `history` parameter, and background diagnostics attribute the
  statement judge to its own job rather than the claims pass.
- A tool the repeat guard refused after six failed calls can be called again once another call succeeds: a successful call is progress and ends the run of failures, so a game master that looked the ways up with another tool is not left blocked from `resolve_round` and `narrate` for the rest of the turn.
- The claims pass prompt says that a line which agrees with a recorded claim but adds a new detail, distinction, prediction or reason of its own does make a new claim, so that part is recorded instead of being dismissed as agreement.
- The game master prompt now says that, once judge_action lets an attempt work, the player's character's outcome carries exactly what the player's message states: no step the player did not write (a delivery the message only prepared for is not made), and another character's warning, plea or offer does not cancel the action or stop or turn back the player's character unless the player's message says so.
- The wait instruction leaves the player's character where the player's last message put it and forbids moving it, giving it work or narrating it setting off on its own when the player only let time pass.
- A helper on a model that thinks now gets its kind's full token ceiling for the request when its budget came from an estimate of the answer: thinking is paid from the same output limit, so the answer-only estimate was spent before the answer and helpers were cut off (structured helpers ended the turn with a length stop).
- Story agents get the story folder (worlds, sessions, media and character folders) registered as writable with DSH's sandbox policy, so a file tool can write where a world's tool switches allow.
- A character made up without an explicit place goes to the one new place the same edit makes when there is exactly one, and only otherwise to where the player's character stands. The world author prompt asks for the place to be named and explains the fallback.
- The lore-conflict check no longer rejects a valid quote that names the entry it comes from.
- Helper logs handle nested zstd streams.
- Benchmark failures preserve their partial results, and a failed row no longer hides the results of the rows before it.
- Characters moved by a world-authoring edit take in the place they arrive at, so they know its ways out. A refused
  move names only open ways to places the character knows.
- A legal out-of-character command that moves a character over a way it does not know now carries the move itself
  (the missing `ignore_exits` is filled in), so a local model that keeps omitting the flag no longer ends the turn
  without an answer.
- A character travelling to a known place routes over the open ways between known places, so a game master no longer
  has to work out each hop or the character's per-exit knowledge.
- An agent that keeps repeating a refused call is steered once to finish the turn, then stopped as a hook rather than
  as a player action; the stopped-turn note says it was the repeat guard.
- A compaction window too small to yield a shorter summary is skipped, and DSH's refusal to fold a summary that is
  not smaller no longer fails the turn.

## 0.18.0 — 2026-12-14

### Changed

- Requires DSH `>=0.3.0-rc.1 <0.3.1` and Node.js `^24.22.3 || >=26.13.1`. The previous DSH line,
  `>=0.2.2-rc.3 <0.2.3`, is dropped. The build now uses Cordis `~4.2.0`, the `@deepseek-ai/dsh-session-data`,
  `session-data-persisted`, `session-store` and `tool-registry-native` packages, React 19, and
  `@dsh-ai-providers/core` `^0.10.0`.
- The browser HTTP API registers through `webServer.register({ auth })` and its own `apiAuth` rule instead of DSH's
  removed `connection.requestRejection` hook. Detached sessions are built with `Session.fromData` and
  `ArraySessionData` through `ctx.sessionData`, and the server admits requests before the `/roleplay-api` handler runs.
- Tool visibility is maintained through per-agent tool offers (`AgentToolRegistry.set` and the
  `agent.ctx.tools.include`/`restrict` APIs) instead of step-time `when` conditions. Offers are renewed when an agent is
  created, after tool execution, before a step and at turn end, so changes to a world's files or settings reach the next
  step.

### Fixed

- Session and authoring openings, chat rebuilding, chapter sessions and detached authoring sessions follow DSH 0.3's
  session-data model. The DSH contract tests now cover the web-server auth rule, `Session.fromData`/`ArraySessionData`,
  `AgentToolRegistry`, and the installed DSH release range; the API contract documentation was updated to match.

## 0.17.1 — 2026-12-13

### Added

- Talk with characters outside the story, and keep earlier session-doctor conversations.

### Changed

- Benchmarked the local environment and optimised the agent flow, story delivery and drift, the keeper, and turn
  delivery.

## 0.17.0 — 2026-12-09

### Added

- Background-music related functions.

### Fixed

- CI and SonarQube issues.

## 0.16.1 — 2026-12-07

### Changed

- Agent turn optimisation.

## 0.16.0 — 2026-12-05

### Added

- More extensive image-generation support, with benchmarking and a tuned image-generation flow.
- More prompt translations.

### Fixed

- Integration fixes, SonarQube issues, and expanded test coverage.

## 0.15.1 — 2026-12-01

### Added

- Chapter management and tests for absent systems.

### Fixed

- DSH contract and SonarQube issues.

## 0.15.0 — 2026-11-29

### Added

- A data model update for better encoding.
- Narrative and relationship tracking with event references.
- Claim filtering and bulk confirmation in the Claims panel.
- Enhanced story planning and decision tracking.
- Separated code-analysis and publishing workflows, with publishing triggered by a tag.

### Fixed

- CI failures.

## 0.14.0 — 2026-11-24

### Added

- Plot authoring: grounded plots, a story planner, and an optional hook check.

### Fixed

- UI improvements and SonarQube issues.

## 0.13.5 — 2026-11-22

### Changed

- Various UX updates.

## 0.13.4 — 2026-11-19

### Changed

- Optimised tools and added minor features for real-time synced sessions.

### Fixed

- SonarQube issues.

## 0.13.3 — 2026-11-18

### Fixed

- Import-flow fixes and SonarQube issues.

## 0.13.2 — 2026-11-18

### Added

- Skills and better operation for the authoring agent.

## 0.13.1 — 2026-11-18

### Added

- Card review UI during import.

### Fixed

- SonarQube issues.

## 0.13.0 — 2026-11-17

### Changed

- Improved imports for long SillyTavern cards.

### Fixed

- Minor code and documentation fixes, CI, and SonarQube issues.

## 0.12.7 — 2026-11-16

### Fixed

- Image-handling fixes, sync-behaviour updates, bug fixes, and expanded test coverage.

## 0.12.6 — 2026-11-14

### Changed

- Compatibility upgrade for DSH 0.2.2-rc3.

## 0.12.5 — 2026-11-14

### Fixed

- Usability and UI fixes, DSH contract fixes, and SonarQube issues.

## 0.12.4 — 2026-11-12

### Added

- Structured world openings.

## 0.12.3 — 2026-11-12

### Changed

- Migrated commands to DSH's commands route.

## 0.12.2 — 2026-11-11

### Fixed

- Usability fixes.

## 0.12.1 — 2026-11-11

### Added

- Translations.

### Changed

- Migrated away from DSH UI controllers and fixed minor authoring-flow issues.
- Updated benchmarks and fixed issues found during benchmark runs.

### Fixed

- Dependency fixes and an offloading hang, DSH contract fixes, and Windows test issues.

## 0.12.0 — 2026-11-10

### Added

- Autonomous stories, dreams, workspace folders, and observability.

## 0.11.1 — 2026-11-07

### Fixed

- Roleplay-flow fixes, a benchmark extension, and parameter fine-tuning.

## 0.11.0 — 2026-11-05

### Changed

- Ported to DSH 0.2.2 releases.

## 0.10.2 — 2026-11-04

### Fixed

- Various UX fixes.

## 0.10.1 — 2026-11-03

### Added

- Comprehensive tests for session statistics, timeline comparison, transcript generation, and wait parsing.

## 0.10.0 — 2026-11-02

### Added

- Reference sidebar, recall preview, and turn diagnostics.

### Fixed

- Benchmark data fixes.

## 0.9.1 — 2026-10-31

### Changed

- Decoupled DSH voice input and added more auditing tools.

## 0.9.0 — 2026-10-31

### Added

- Reusable world check.

## 0.8.2 — 2026-10-30

### Added

- Model-free card imports.

### Changed

- Updated DSH compatibility.

## 0.8.1 — 2026-10-30

### Added

- Resumable world imports, world commands, and open-world casting.

### Fixed

- UI fixes.

## 0.7.3 — 2026-10-29

### Added

- Use a card to update an existing imported world.

### Fixed

- SonarQube quality-gate issues.

## 0.7.2 — 2026-10-28

### Added

- The imported session can see the original card for comparison and references.

### Fixed

- SonarQube issues.

## 0.7.1 — 2026-10-26

### Changed

- Import flow reworked with additional fixes and guards, and UI control flow improved.

## 0.7.0 — 2026-10-26

### Added

- Cross-platform remote sync with rclone, using a repository.

### Fixed

- CI, Ubuntu runner failures, and expanded test coverage.

## 0.6.1 — 2026-10-24

### Fixed

- UI improvements.

## 0.6.0 — 2026-10-24

### Added

- Optional decision models for faster, cheaper output and additional checks.

### Fixed

- Documentation updates.

## 0.5.0 — 2026-10-23

### Changed

- Updated the plugin for DSH 0.2.1. This is a breaking change for DSH 0.2.0, so support for 0.2.0 is dropped.

## 0.4.1 — 2026-10-22

### Added

- Memory skeleton, tag vocabulary, background switch, and cache-friendly serial mode.

## 0.4.0 — 2026-10-21

### Changed

- Improved recall, verbatim imports, card review, and the quality gate.
- Fixed the release flow.

### Fixed

- SonarQube issues.

## 0.3.6 — 2026-10-20

### Added

- Lore library and import from separate SillyTavern lorebooks.

## 0.3.5 — 2026-10-20

### Added

- Prompt library and conversion from SillyTavern presets.

## 0.3.4 — 2026-10-19

### Added

- Roleplay catalogue integration for resource sharing.
- Doctor, importer, and editor patches.

## 0.3.3 — 2026-10-18

### Fixed

- Model-behaviour fixes and an updated UI gap.

## 0.3.2 — 2026-10-17

### Added

- Dice tool, optional tool selection and masking, and overriding the default MCP prompt-injection behaviour.

## 0.3.1 — 2026-10-17

### Added

- World translation.

### Fixed

- UX fixes.

## 0.3.0 — 2026-10-15

### Changed

- Finished custom UI support, implemented a consolidation round and deferred rendering, and made multiple UX fixes.

## 0.2.1 — 2026-10-15

### Added

- User-facing evaluation, an experimental entry reordering option, more debug display, test coverage, and basic
  custom UI and styling with authoring support.
- Sidebar-free rendering.

### Changed

- Improved development tooling and local-model tool-calling behaviour.
- Fixed prompt accuracy and sandbox issues.

### Fixed

- Documentation updates.

## 0.1.1 — 2026-10-13

### Fixed

- Roleplay bug fixes and QoL improvements.
- Published version 0.1.0 and set up the release pipeline with trusted publishing.

## 0.1.0 — 2026-10-12

### Added

- Initial DSH Agentic Roleplay bundle: a SQLite session store and repositories, multi-turn chat, the committer/agentic
  loop, memory recall with hybrid retrieval, and location and reranking recall.
- Character, location, item, faction, relationship, and lore authoring; world-state/assets editor; AI-assisted world
  authoring, SillyTavern import, external LLM support, and per-session prompt authoring overrides.
- Simulation and real-world time sync, triggers and pregeneration, rollback and forking, OOC commands, and memory-time
  expiration with entity knowledge.
- Image generation, TTS, STT, ST card media download, and an image gallery with reuse.
- UX fixes, test scripts, documentation, and editor and autonomous-action QoL improvements.

## 0.0.0-stage — 2026-10-12

### Added

- Staging publish of the initial roleplay workspace.
