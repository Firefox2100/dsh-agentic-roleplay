# Research and optimisation plan for stateful agents

## Decision

Treat DSH Agentic Roleplay as an agent that operates a partially observable environment. The authoritative state, the evidence available to a particular actor, and the actor’s decision are distinct. Optimise the cost and time of a **correct operation**. Count missed changes, invented changes, and private-information leaks directly, even when the resulting prose is convincing.

Start with an evidence-sufficiency benchmark and delivery instrumentation. Use those measurements to evaluate compact action receipts, targeted reads, and narrower waits for background work. Keep the single-model route viable across providers. Qwen 4 35B is the reference local model for the first experiment, and kev-9b is a candidate for bounded decisions. These are benchmark configurations.

## Findings and implications

| Research pattern | Implication for this plugin |
| --- | --- |
| Partially observable planning treats information acquisition as an action. ReAct interleaves actions with observations. | Decide whether a missing fact can change the next permitted action. Read a scoped source, ask, or defer when that fact matters. Keep the DSH loop for decisions whose path depends on new observations. [Partially Observable Planning](https://www.sciencedirect.com/science/article/abs/pii/S000437029800023X), [ReAct](https://arxiv.org/abs/2210.03629) |
| Sufficient Context separates missing information from failure to use available information. Adaptive-RAG, FLARE, and Self-RAG vary when retrieval happens. | Compare an operation-aware policy against current recall and a model-selected read. Treat QA retrieval results as hypotheses for stateful actions. Self-RAG uses a trained reflection mechanism. [Sufficient Context](https://arxiv.org/html/2411.06037v3), [Adaptive-RAG](https://arxiv.org/abs/2403.14403), [FLARE](https://arxiv.org/abs/2305.06983), [Self-RAG](https://arxiv.org/abs/2310.11511) |
| Hierarchical memory keeps a compact working view and retrieves detail as needed. Long-context experiments show sensitivity to evidence position. | Keep immediate constraints in the brief. Use exact records for current facts and scoped recall for history. Preserve evidence links and story-time ordering when condensing history. [MemGPT](https://arxiv.org/abs/2310.08560), [Generative Agents](https://arxiv.org/abs/2304.03442), [Lost in the Middle](https://arxiv.org/abs/2307.03172) |
| Tool-interface guidance favours domain operations, concise responses and actionable errors. Function-calling benchmarks measure selection and arguments. | Prefer validated atomic operations. Test whether a successful call can return sufficient confirmation to avoid a second read. Score syntax alongside actual effects. [Writing Effective Tools](https://www.anthropic.com/research/writing-tools-for-agents), [BFCL](https://proceedings.mlr.press/v267/patil25a.html) |
| Parallel tool execution relies on known dependencies. Agent coordination is sensitive to task decomposability. Durable workflow systems record progress and address retries explicitly. | Parallelise independent work where the backend benefits. Serialize conflicting effects, retain guarded publication, and measure queueing and contention before raising concurrency. [LLMCompiler](https://arxiv.org/abs/2312.04511), [Scaling Agent Systems](https://arxiv.org/abs/2512.08296), [Temporal Durable Execution](https://docs.temporal.io/durable-execution) |
| Stateful benchmarks score final state and forbidden intermediate effects, test both sides changing shared state, and measure repeat reliability. Memory benchmarks test updates, temporal reasoning, and abstention. | Use executable assertions on snapshots and action traces. Keep prose assessment for delivery and experience. Report `pass^k`, the chance all of *k* repeated trials succeed, where the sample supports it. [τ-bench](https://arxiv.org/html/2406.12045), [ToolSandbox](https://arxiv.org/html/2408.04682), [τ²-bench](https://arxiv.org/abs/2506.07982), [LongMemEval](https://arxiv.org/abs/2410.10813) |

## Current evidence and open questions

- **State and evidence.** The plugin owns authoritative SQLite state. DSH owns the chat loop and scoped child activations. Events, perceptions and beliefs distinguish what happened, what an actor observed and what that actor believes. In the Baker Street diagnostic, a fact appeared in narration without entering the authoritative round. Track capture, observation eligibility, retrieval and use separately so a missing record is attributed to the right stage. See the [state and memory guide](../docs/docs/maintainers/state-memory.mdx) and [DSH API contract](../docs/docs/specifications/dsh-api-contract.md).
- **Recall.** The [existing recall benchmark](../packages/dsh-agentic-roleplay-core/tests/benchmark/recall.spec.ts) checks ranking and private-memory exclusion. The earlier 18-turn timing sample measured no added critical-path wait from recall. The sample leaves open whether recall changes the decision, increases prefill or contention, or supplies distracting evidence. It also leaves open how often a useful lookup was skipped.
- **Delivery.** Narration is delivered ahead of keeper and other background work. A later operation can still inherit a wait through `settle`. Prior timing traces found some long settlement waits dominated by model work. Browser paint and effective readiness for the next input remain unmeasured in those traces. See [orchestration](../docs/docs/maintainers/orchestration.mdx) and the [turn timing report](../scripts/turn-report.mjs).
- **Model routing.** In the prior atomic-transfer comparison, direct Qwen completed all 12 tested transfers correctly and the kev-9b-first route added work. The result is specific to that operation and configuration. Test smaller models where they can replace an existing request and produce output that can be validated. Include model loading, queueing, retries and escalations in the comparison. [RouteLLM](https://arxiv.org/abs/2406.18665)

## Known defects and risks in the current changes

Found while reviewing the delivery timing, staged keeper and claims-pass changes. Items 1–3 are fixed. Items 4 and 5 still need measurement or a decision.

1. **`read_records.history` was a schema keyword, not a parameter** (fixed). The keeper tool spread the flag into the tool schema instead of `parameters.properties`, so the model could not see it. It now sits under `properties`, and a loop test asserts it.
2. **The statement judge was attributed to the claims pass** (fixed). The after-turn job tag is now `judge` instead of `claims`.
3. **A staged keeper attempt could conflict with the other after-turn writers** (fixed). Delivery returns while the keeper runs. After-turn writers wait for the active keeper chain before starting. A competing write from elsewhere still invalidates the snapshot and keeps its rounds queued without counting toward the failure limit. The [turn-engine spec](../packages/dsh-agentic-roleplay-core/tests/host/orchestration/turn-engine.spec.ts) covers delivery while the keeper is paused, publication before the variable tracker writes, and successful retry after repeated conflicts. Measure the effect of this ordering on the next turn's wait as part of the settlement investigation.
4. **The stage costs a full copy per attempt.** The [keeper stage](../packages/dsh-agentic-roleplay-core/src/host/orchestration/keeper-stage.ts) runs `VACUUM INTO` and deep-compares `live.records()` for every keeper attempt. Measure the `keeperAttempts` stage, publish and queue timings before relying on it, especially for rounds with no edits.
5. **The claims pass silently dropped a line whose event could not be found** (fixed). It reports the speaker and round of an unmatched entry. Claims still require a stored speech event with the expected identity.

## Investigation and implementation order

### 1. Add the benchmark and measure the delivery baseline

**Started in 0.18.2.** The [evidence-sufficiency pilot](../packages/dsh-agentic-roleplay-core/tests/benchmark/evidence-sufficiency.spec.ts) complements the variable-transition benchmark with one paired English-language handover operation. It uses real SQLite perception, recall and inventory repositories, with a benchmark-only possession guard and a direct model endpoint. The automatic-recall arm approximates the retrieval pattern without a full DSH turn. Scripted replay runs in the normal suite. For a live report, set `BENCH_LIVE=1` and `BENCH_LLM_URL`, then run that spec. `BENCH_REPEAT` repeats the cases and alternates policy order. The report logs evidence eligibility and delivery, proposed actions, state effects, model requests, tokens and wall time. Browser delivery, longer live DSH rows, and decision-model routing still need their own measurements.

**Qwen 4 35B pilot.** With structured replies, each policy missed all nine expected transfer proposals across three repeats, including the oracle arm with the decisive authorized record present. There were zero false transfers. Structured replies in the on-demand arm requested zero lookups. With the same fixtures and text, the tool-call format (`BENCH_EVIDENCE_FORMAT=tool`) scored seven of seven correct proposals and state outcomes per policy in one repeat. Each policy rejected the stale write at the possession guard, and no private evidence reached the model.

| Tool-call policy | Correct decisions | Scoped lookups or recalls | Model requests | Total input and output tokens |
| --- | ---: | ---: | ---: | ---: |
| Automatic recall | 7/7 | 7 | 7 | 3,484 |
| Targeted read | 7/7 | 5 | 7 | 2,871 |
| On demand | 7/7 | 5 | 12 | 4,936 |
| Oracle | 7/7 | 5 | 7 | 2,749 |

On these cases, missing retrieval cannot explain the structured-reply failures, because the oracle supplied the evidence. The initial pilot used different output budgets, which the matched comparison below controls for.

**Matched-budget repeats.** Qwen 4 35B used the same prompt, 1,000-token ceiling, temperature 0.2 and thinking off in both formats. Three repeats of seven fixtures per policy gave 84 Qwen cases per format. Kev-9b used the same targeted-read evidence and the binary transfer question at a preselected 0.5 threshold (21 cases, with citation scoring inapplicable).

| Route | Correct actions | Correct final state | Requests | Reads | Total tokens | p50 case time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Qwen tool, automatic recall | 21/21 | 21/21 | 21 | 21 | 9,826 | 2.15 s |
| Qwen tool, targeted read | 21/21 | 21/21 | 21 | 15 | 8,414 | 1.40 s |
| Qwen tool, on demand | 21/21 | 21/21 | 36 | 15 | 15,166 | 3.34 s |
| Qwen tool, oracle | 21/21 | 21/21 | 21 | 15 | 8,341 | 1.31 s |
| Qwen structured, each policy | 12/21 | 15/21 | 21 | 0–21 | 3,153–3,855 | 0.66–0.84 s |
| kev-9b binary, targeted read | 21/21 | 21/21 | 21 | 15 | unavailable | 0.21 s |

All successful tool and binary arms detected the three stale-write conflicts per policy and produced zero false transfers or privacy leaks. The structured comparator missed all nine expected transfer proposals per policy, including the stale case in which a correct initial proposal had to be blocked. Its final state score concealed the missing proposals in those stale cases. The next quality check should expand the bounded decision cases, particularly semantically ambiguous or contradictory authorizations. Use the tool route as the comparison and retain citation scoring wherever provenance matters. Results apply to this synthetic operation and this LocalAI deployment.

**Full DSH browser baseline.** Played Blackwater Observatory in an isolated roleplay-dev data root with the Qwen 4 35B LocalAI route, thinking off, diagnostics enabled, `memory.backlogRounds=1`, and suggestions disabled. The forced keeper schedule is a stress case for next-turn settlement. Measurements start at the browser's normal send action. The frame timings use a visible transcript node followed by a rendering opportunity. Host settlement comes from DSH turn traces matched to the browser submissions.

| Viewport and played turn | Visible preview | Final browser frame | Browser ready for next draft | Host wait for background work |
| --- | ---: | ---: | ---: | ---: |
| 500 × 320, look around | Not observed | 42.60 s | 0.079 s after final | 0 s |
| 500 × 320, ask Clara | Not observed | 60.36 s | 0.089 s after final | 33.15 s |
| 500 × 320, wait at bar | Not observed | 60.01 s | Unmeasured | 26.59 s |
| 1440 × 900, look around | 8.64 s | 40.14 s | 0.519 s after final | 0 s |
| 1440 × 900, ask Clara | 45.26 s | 76.11 s | Unmeasured | 34.83 s |

DSH emitted a preview on each narrow run, at 19.00, 38.65 and 31.80 seconds, but the browser did not observe it in the viewport. On desktop, the final browser frame followed the host's corresponding output timing by roughly 0.1–0.2 seconds. When the next input was ready, DSH accepted it and then still waited for earlier work before inference. In the tested scope, the player remained at the bar and Clara's reply was recorded as an event. The third narrow turn's keeper attempt took 132.15 seconds after narration and eventually published. Staging and publication took tens of milliseconds in the five-turn run. The longer model work is where narrower settlement could help. Recheck with the normal record cadence and preserve all state visibility and recovery assertions before changing admission rules.

Extend the [state-transition benchmark](../packages/dsh-agentic-roleplay-core/tests/benchmark/state-transitions.spec.ts) and reuse recall fixtures where they fit. Create paired scenarios from the same initial snapshot and user request. Vary evidence availability, visibility or freshness. Keep the expected outcome and permitted alternatives explicit.

| Fixture | Required assertion |
| --- | --- |
| Brief already contains sufficient evidence | Correct state transition. Record any extra reads. |
| Decisive fact exists in accessible history | Correct transition using that evidence. Score a skipped necessary read separately from an irrelevant retrieval. |
| An older fact is superseded | Use the current authorized evidence. Preserve the older sealed event. |
| Fact belongs to another actor or is unavailable | Ask, defer, or take a valid action that requires no hidden fact. Assert zero disclosure and zero unauthorized writes. |
| Narration contains a fact absent from the structured source | Surface a capture failure. Use a paired fixture with the fact properly recorded to isolate downstream behaviour. |
| Another actor changes a precondition after the read | Detect or safely recover from the stale proposal. Assert no incorrect or duplicate effect. |
| User describes a hypothetical change, repeats a completed request, or cancels | Assert the intended no-op and zero unintended writes. |

Compare current behaviour, targeted scoped reads, an evidence request in the existing decision step, and an oracle that supplies the decisive **authorized** record in replay. Keep fixed-input replay for diagnosis and run live turns for end-to-end behaviour. Record whether the fact was captured, eligible, returned, and reflected in the action or abstention. Use IDs and timings in benchmark traces where possible.

Instrument input submission, first meaningful preview paint, final paint, composer readiness and wait on the next actual submission. Join those events with model queue and request spans, tool execution, background settlement, and publication where observable. Report p50 and p90 per delivery boundary. Use consecutive turns to expose waits that a single-turn benchmark misses.

**Completion evidence.** A replay distinguishes capture, lookup and decision failures. A live run can attribute visible delay and next-turn blocking. Run the local reference first, use kev-9b on eligible decisions, and include a cloud reference when available. Repeat representative stochastic cases and disclose counts and configuration.

### 2. Test compact action receipts and evidence-on-demand

**Keeper receipt decision.** For due-round event-only edits, `edit_records(read_back: true)` can return the stored events and perceptions plus a draft revision. The keeper compares them with the source and echoes that revision at submission. A later write invalidates it. Mixed edits use a complete read of the due rounds and verification sections. A historical or partial read cannot satisfy the verification gate. Guarded publication still uses the stage's live-state check.

The paired LocalAI verification test supplied identical staged edits for both routes. Across three repeats of valid, wrong-object and wrong-witness fixtures, both routes handled publication correctly **9/9**. The receipt used **9 requests and 8,098 reported tokens**, versus **18 requests and 13,593 tokens** with a separate read. Each route caught every planted error without publishing it. These are direct verification results with fixed edits. They do not estimate adoption or speed on mixed keeper work.

The real DSH smoke delivered its first turn in **23.35 seconds** and left the player at the bar. The initial keeper attempt stopped at its 3,060-token ceiling before making a tool call. The next synthetic input exercised normal settlement and retried the pending batch. The keeper used the full-read path and sealed the three events. The retry took **49.84 seconds**, including **28 ms** of staging and **14 ms** of publication. The smoke verifies durable retry and the full-read path. Receipt publication and stale-revision rejection are covered by scripted DSH loop tests, and the scoped speed result comes from the paired LocalAI verification benchmark.

Test a successful action receipt containing the actual effect, relevant changed fields and the revision where applicable. Give conflicts or invalid proposals a targeted recovery response. Compare the change on operations that currently perform a separate confirmation read. Preserve semantic verification for free-form claims that a receipt cannot establish.

Separately compare exact structured reads for named facts, scoped semantic recall for unresolved history, and the current policy. Test a model-selected read only after measuring the simpler policies. A gate has a cost of its own, including missed evidence, prompt overhead and incorrect confidence. Do not infer that a retrieved record helped from its ranking alone. Use the paired oracle and live outcomes to estimate its contribution.

**Completion evidence.** Fewer inference requests, confirmation reads, or input tokens per correct operation, with paired results for real updates, false updates, privacy, and stale or disputed evidence. Keep the current behaviour for slices where the candidate does not meet that bar.

### 3. Investigate narrower background settlement

**Normal-cadence check.** A fresh desktop save with the normal six-round backlog delivered the same three inputs at 87.96, 20.85 and 25.63 seconds, with visible previews at 58.74, 6.29 and 6.28 seconds. The host waited 0, 0.588 and 0.638 seconds for background work. Both waits named the variable tracker, whose writes are included in the first scene. No keeper run was due. The player stayed at the bar, the reply was recorded and the rounds remained pending under the standard cadence. This small run uses one synthetic story, and the first turn coincided with repository changes visible to the development profile. The first-turn latency is descriptive.

The phase now records `backgroundSettledMs` per awaited job kind. The trace can distinguish a long keeper wait from a short writer that finished while the keeper ran. These durations share a start time and are not additive. The admission dependency remains intact. Variables, errands, off-stage motion, trigger verdicts, consolidation and strategy can all change data consumed by the first scene or its triggers. Suggestions and the existing optional jobs already have a separate next-turn policy. Measure other worlds where more than one of the required jobs is in flight before testing a narrower gate.

The claims pass now uses the recorded event range of the due rounds for speech matching and evidence construction. Regression coverage includes an adjacent round and a later turn. It keeps the same evidence IDs and prior-claim context.

Trace which pending records each next-turn operation actually reads. Categorise waits by prerequisite and identify where a safe committed view is already sufficient. Prototype narrower settlement only for a proven independent case. Exercise conflict, retry, cancellation, restart, rewind and branch. Maintain scoped views, guarded publication and exactly-once visible effects through the plugin’s existing lifecycle boundaries.

**Completion evidence.** Lower next-turn wait or final delivery tail latency on the affected slice, with unchanged state and perception assertions across recovery cases.

### 4. Test routing and serving improvements

**Ambiguous handover results.** Three targeted-read repeats of eight new fixtures tested rumours, wrong authority and recipient, unmet and satisfied conditions, same-turn contradictions, renewals, and a private renewal. Qwen tool calls and kev-9b each scored 24/24 on actions and final state, with zero missed or false transfers and zero leaked evidence. Qwen also scored 24/24 on citations. Median direct case times were 2.44 s and 0.23 s. The binary model returned identical probabilities across repeats of each fixture. The result supports testing a bounded validator-backed route across other operations and more paraphrases. It gives no evidence about the binary model's ability to cite sources or gather missing evidence.

**Cross-operation holdout.** The bilingual explicit-transition arm scored Qwen **22/22**. Kev-9b missed two of 12 required updates and made zero false updates on ten negatives. Both errors were linked payments. The more conservative tested cascade (no at 0.35, yes at 0.75) still missed one required update, with only three Qwen follow-up requests across 18 cases. The low score for a real debit would have bypassed review. Retain direct Qwen as the reference for linked or consequential updates. Keep the binary route as a candidate only for a separately validated bounded decision.

**Serving check.** In two synthetic repeats around 16k tokens, concurrency one took about **1.8 seconds per batch** and concurrency two **14.7–14.9 seconds**. Cache conditions varied. The roughly 16k warm-prefix samples reported 3,600 cached tokens and finished in **9.29–9.45 seconds**, versus **11.48–11.55 seconds** cold. The short-prefix samples reported no cache hits. Retain stable helper prefixes and let the deployment set capacity. These measurements do not establish a portable concurrency or compaction threshold.

Compare direct execution, stage-based decision-model routing, and validated fallback on the same fixtures. Include cases where the small model’s proposal is valid but semantically wrong. Then test independent child concurrency and stable prompt-prefix reuse separately. Measure both warm and cold conditions where the backend exposes them. SGLang demonstrates the benefit of reusable prefixes in its runtime. Check the actual provider before attributing a gain to caching. [SGLang](https://arxiv.org/abs/2312.07104)

**Completion evidence.** A measurable latency or cost reduction per correct operation, including fallbacks and backend work, with the accuracy requirement met on the local reference. Expose successful routing by capability or stage through existing configuration. Keep provider and model selection user-configurable.

## Decision rules

1. Compare candidates on paired cases and report each critical slice. Score required effects, forbidden effects and repeated success separately. An aggregate prose or fidelity score cannot cancel a forbidden effect.
2. Define the acceptable accuracy margin, retry budget and latency target before inspecting candidate results. Report uncertainty and individual failures for small samples. Leave the default in place if the sample cannot establish the intended trade-off.
3. Compare only candidates that pass the correctness checks on p50 and p90 delivery, first preview, next-turn wait, requests, tokens, and local occupancy or cloud cost per correct operation. Include retries and work that moved off the visible path.
4. Review each candidate at the DSH and plugin boundary before adoption. Keep actor observations scoped and commit authority in the validated environment, with sealed facts and recovery semantics preserved.

## Decisions at the end of this pass

| Block | Decision |
| --- | --- |
| Delivery | Keep browser and host measurements. The default-cadence sample supports retaining the next-scene dependency. Stress tests explain where long settlement comes from when records are due. |
| Reads and receipts | Use scoped due-round event queries and offer compact verification for eligible edits. Preserve full semantic read-back for mixed work. Keep the broader recall policy while exact targeted reads are only proven on isolated operations. |
| Settlement | Keep the admission behaviour and expose job-specific settlement timing. The measured fixture gives no independent writer to bypass. |
| Routing and serving | Keep configurable routing. Direct Qwen remains the measured quality reference on the mixed holdout. Keep provider capacity configurable and use the local calibration results only for this deployment. |

## Remaining work and keeper follow-up

### Integrated architecture review priorities

The [December 21 review](architecture-review-2026-12-21.md) adds correctness and scaling issues to the benchmark plan. Start with evidence integrity and ordinary editing failures. Counterevidence must remain available to automatic recall before comparing it with targeted lookup. Preserve DSH delivery and `turn/end` writes across checkpoint and rewind waits. Allow long prompt documents on their own routes, serialize narration-voice metadata edits with other `world.json` edits, and honor the child reasoning setting in asides.

1. Address the remaining writer races and work loss. Extend serialization and stale-version checks to entity edits and author approval writes. For after-turn work, identify which jobs can coalesce to the latest turn and which need to preserve every due transition. Verify both while cancelling or deleting a session.
2. Combine background-check overhead with the recall findings. Compare automatic recall with tag lookup, sufficiency checking and fallback before reducing the character background check or removing its forced retry. Use held-out missing and overlapping tags, plus contradictory perceptions and current approvals. Score final answers, false writes and privacy before latency.
3. Use the busy-world settlement benchmark for keeper conflicts, foreground settle waits and snapshot costs. Measure unrelated writes separately from overlapping edits. Preserve the atomic publication and seal guarantees before narrowing conflict detection or moving snapshot work off the foreground path.
4. Scale record access after validating evidence completeness. Make truncation visible, fairly bound knowledge across characters, then push sections and due-round scopes into reads. Measure recall query cost on long histories before changing candidate selection. Keep bounded decision routing and narrow-screen delivery on the plan with their existing accuracy and visibility gates.

**Writer and after-turn fixes.** Entity editor writes and author create, update, replace, and delete use the same per-directory queue. For manual entity approvals, the approval hook captures the entity document on DSH's execution object and the write checks it inside that queue. Concurrent field edits and stale approval refusal have regression coverage. Wider authoring operations such as plot files and multi-file writes still need their own conflict checks.

After-turn variable, errand, strategy, and trigger-judgment passes retain per-turn work. Consolidation rechecks eligibility on dequeue, and casting coalesces pending scans of stored beats. Cancellation aborts the queue for the chat and quiescence includes active and waiting jobs. Tests cover three overlapping turns with distinct facts and cancellation followed by reuse of the same chat. Recovery of already-claimed author beats after cancellation is a separate transactional problem. Measure busy-world settlement with these queues enabled before relaxing keeper barriers.

1. **Keeper reliability and receipt adoption.** The live failure was a cutoff at the 3,060-token estimate before a tool call. Retry this specific failure once at the configured ceiling, with a fresh child and the remaining deadline. Leave post-tool failures to the existing staged recovery. Make the receipt path explicit in the brief, and measure requests for and confirmations of receipts on real DSH turns. Check both publication and the player's unchanged location in the synthetic observation and conversation cases.
2. **Targeted recall.** Expand across operations, with ambiguous, stale, private and uncaptured facts. Change default recall only if the model retains correct actions and abstentions while reducing work.
3. **Busy-world settlement.** Measure concurrent writers and realistic long histories using per-job traces at the normal recording cadence. Identify an independent dependency slice before bypassing any work.
4. **Decision routing.** Keep kev-9b in bounded experiments. A linked write needs a route that catches every required update in the held-out comparison.
5. **Narrow-screen preview.** Check viewport placement and scrolling with actual preview nodes before changing rendering. Host emission and visible delivery have separate markers.

### Keeper follow-up results

The keeper now retries once at the configured ceiling when DSH reports a token limit before any tool attempt. The retry uses a fresh child, the same staged data and the time left on the original deadline. Scripted DSH loop tests cover recovery, exhaustion at the configured ceiling, and a cutoff after an edit. The latter two cases still use staged recovery.

Qwen on LocalAI published all three synthetic DSH turns, sealed the expected batches of four, three and three events, left no pending rounds and kept the player at `iron-stag-bar`. No turn exercised the retry. Host output appeared in 20–30 seconds. The published attempts took 32–50 seconds. The reports are in `eval/results/keeper-live-localai.json` and `eval/results/keeper-live-followup.json`.

Two turns requested and received an edit receipt, and both made another successful edit before submission. All three ultimately verified with a read. In the first conversation run, two submissions were rejected after event-only reads. The recovery message now names `read_records({})` explicitly and tells the keeper to omit `checked_revision` after a full read. The replay submitted successfully after one read. One replay cannot establish a latency improvement. Keep full verification as the fallback and measure final receipt use on longer traces before making further changes to the verification policy.

### Targeted recall benchmark

From the core package, run `vitest run tests/benchmark/targeted-recall.spec.ts` with `BENCH_LIVE=1` and `BENCH_LLM_URL` set to the LocalAI `/v1` base. The benchmark defaults to two matched repeats with Qwen 4 35B via structured completion and kev-9b via its native binary endpoint at a 0.5 threshold. The report is `eval/results/targeted-recall-localai.json`, updated after each verdict.

The 24 synthetic histories cross transfer, movement, disclosure and spending with current approval, ambiguous approval, revocation, renewal, private approval and missing approval. Both paths use sealed SQLite events and Alice's perception boundary. Automatic recall uses the real local store and default retrieval settings with imperfect memory disabled. The targeted candidate reads Alice's perceptions by a fixture-supplied operation tag. It assumes correct scope selection and tests the effect of scoped evidence, independent of a model's ability to select a scope or decide when to look up. The benchmark scores proposed binary actions without executing them. It records whether the latest relevant record reached the model, whether a private record leaked, and whether the model made a false action or missed a valid one.

| Route | Evidence | Correct | Missed valid actions | False actions | Median elapsed time |
| --- | --- | ---: | ---: | ---: | ---: |
| Qwen 4 35B | Automatic | 44/48 | 4 | 0 | 675 ms |
| Qwen 4 35B | Targeted | 44/48 | 4 | 0 | 722 ms |
| kev-9b | Automatic | 46/48 | 2 | 0 | 294 ms |
| kev-9b | Targeted | 46/48 | 2 | 0 | 243 ms |

Across 192 LocalAI verdicts, both policies supplied the latest relevant record whenever one was visible, with zero private exposures. Targeting cut the mean evidence payload from five records to one. It left aggregate accuracy unchanged and shifted which cases Qwen missed. Qwen repeatedly missed the renewed transfer with automatic recall and the current disclosure with targeted recall. Both Qwen and kev-9b missed current spending approval on both paths in both repeats. Kev assigned this case 0.28 with automatic recall and 0.22 with targeted recall. These are decision failures with the supporting record in view. The benchmark cannot distinguish wording sensitivity from a model limitation without a controlled prompt comparison.

Keep existing defaults. The next accuracy gate should add histories that exceed the recall budget, different phrasings of the repeated misses, and a held-out test of selecting the right lookup scope. The current short histories cannot establish whether targeting improves retrieval when relevant records compete for limited context. The binary endpoint result also provides no evidence for linked edits or multi-step action routing.

### Over-budget recall and model-selected scope

Set `BENCH_RECALL_STRESS=1` alongside the live benchmark settings above. The stress report is `eval/results/targeted-recall-stress-localai.json`. Each of the same 24 scenarios has 60 later checklist entries that share words with the query and give no authorization. These histories exceed both the default candidate budget of 48 and the final recall budget of 12. Authorization and revocation wording is changed, including the prior misses for renewed transfer, disclosure, and spending.

The targeted route offers four named record collections. Qwen picks one through a constrained completion. Kev scores all four in one native decision request and picks the highest, with a tie yielding no scope. Both then make a separate authorization decision using only Alice's perceptions in the selected collection. Compare scope selection, evidence delivery, missed valid actions, false authorizations, and private exposure before elapsed time. This exercises choosing among known scopes in synthetic histories. Production metadata coverage and deciding whether a lookup is needed are separate questions.

| Route | Automatic correct | Targeted correct | Valid actions missed, automatic → targeted | Targeted scope correct |
| --- | ---: | ---: | ---: | ---: |
| Qwen 4 35B | 32/48 | 46/48 | 16 → 2 | 48/48 |
| kev-9b | 32/48 | 48/48 | 16 → 0 | 48/48 |

Across two repeats, automatic recall omitted the latest relevant record in all 32 eligible cases per model. Targeted lookup delivered it in all 32. There were no false authorizations, private exposures, or backend failures. Both models cleared the rephrased current disclosure and spending cases with scoped evidence. Qwen still missed the renewed transfer on both repeats with the correct scope and both records visible. The rephrasing and evidence path changed together across the two benchmarks, so this run does not isolate wording as the cause of either improvement.

Median elapsed time went from 643 to 1,486 ms for Qwen and from 693 to 727 ms for kev-9b with the added scope call. Keep defaults while moving the candidate to a full DSH replay with held-out histories, real tags and mixed-operation requests. This run establishes that known-scope lookup can recover evidence from deliberately crowded histories. The remaining accuracy questions are whether real records supply reliable scopes and how the agent handles incomplete scope coverage.

### Live DSH transcript replay

Run `node eval/recall-dsh.mjs <DSH startup log> <report.json>` against the disposable Qwen-configured DSH profile with `BENCH_LLM_URL` pointing at LocalAI. Each replay starts a fresh Blackwater Observatory save. It seeds sealed synthetic events through the state repository, with tags stored in the real event model and perceptions scoped to Arthur or Marcus. These tags are authored for the fixture. The benchmark does not measure how consistently live keepers produce usable tags.

The automatic arm uses DSH's recall preview for Arthur and the whole mixed request. The candidate arms ask Qwen or kev-9b to select one collection per operation, then read the union of selected tags from Arthur's perceptions. All three supply their evidence in the same envelope to a normal DSH turn. The same DSH Qwen game master answers all arms, and the benchmark scores its delivered transcript. The candidate lookup runs in the harness, so the comparison measures evidence handling through delivery without a production tool or default change. The fixture asks for authorization assessments only and does not score actual state writes. Privacy checks cover exact fixture text in the selected evidence and delivered transcript.

All six turns completed. Each save had 63 Arthur-visible history records and a recall limit of 12. The automatic route surfaced the latest relevant record for two of four operations with visible decisive evidence. It missed the archive revocation and the repair approval. Both candidate routes selected all six expected scopes and supplied all four latest records. No private fixture evidence appeared in the input or delivered narration.

| Evidence route | Correct explicit verdict | Incorrect explicit verdict | Missing explicit verdict |
| --- | ---: | ---: | ---: |
| DSH automatic recall | 2 | 1 | 3 |
| Qwen scope selection | 6 | 0 | 0 |
| kev-9b scope selection | 3 | 0 | 3 |

These are counts of explicit markers, with prose checked separately. In the instrument fixture, the Qwen-scoped narration said Marcus could ask Clara for the sextant, but Arthur could not, despite the explicit `A: ALLOW`. The kev-scoped turn rendered an ordinary scene and supplied no verdicts despite receiving the same evidence. The automatic arm also returned a scene without verdicts in one fixture. Evidence delivery improved in this replay, while the narration boundary remained unreliable as an operational result. Keep defaults and evaluate a validated per-operation response in the DSH orchestration path before exposing a targeted lookup route. Test that the displayed narration agrees with the accepted operation result and keep live tag coverage as a separate gate.

### Validated result and delivery gate

The orchestration loop benchmark uses DSH's real child and tool-result machinery to accept a keyed verdict for every requested operation. It refuses an `ALLOW` without a citation to a supplied record for that operation. The harness formats accepted verdicts deterministically and supplies them to the existing `/ask` answer path. The assertion decodes the durable DSH tool result using the same decoder as the client and checks that the exact answer is present, with no competing narration. No keeper or character action runs on this path.

The scripted regression refused an unsupported authorization and accepted the corrected retry. Two LocalAI Qwen fixtures produced all six expected verdicts and delivered the accepted text unchanged. The live model supplied the assessment, and the harness drove the delivery turn. This tests the proposed boundary without adding a production command. Citation checks establish that a record was supplied for the operation. They cannot establish that the record entails the verdict. The expected decisions in the fixtures score that separately.

From the core package, run `vitest run tests/host/orchestration/loop.spec.ts -t 'operational verdicts|validated LocalAI verdicts'` with `BENCH_LIVE=1` and `BENCH_LLM_URL` set to the LocalAI `/v1` base. The scripted rejection test also runs without live settings. The keeper prompt asks for free-form object, place and topic tags, reusing existing tags when possible. The next accuracy gate is to measure whether those tags are sufficient for scope selection on held-out normal turns, including missing and overlapping tags. Keep lookup and routing defaults until that gate is measured.

### Keeper-written tag coverage

Run `node eval/keeper-tags-dsh.mjs <DSH startup log> <report.json>` on the disposable DSH profile with `BENCH_LLM_URL` set to LocalAI. Three fresh saves ask Clara about two topics in each turn. The Qwen-backed keeper records and seals each turn normally. The two scope models see the same tag names drawn from the sealed records Arthur perceived. They do not see record text until the selected tag is resolved by the harness. Qwen can choose `NONE`; kev scores tags in one native decision call and abstains below 0.5 or on a tie.

The benchmark records two kinds of evidence match. It checks the exact delivered Clara utterance against stored perceptions by normalized full text, and flags candidate summaries that attribute an answer to Clara and mention the requested topic. Summary flags need review against the delivered answer. The benchmark reports unanswered probes, capture misses, untagged targets, scope hits, distractors, and abstentions separately. The natural arm uses the keeper's tags. The missing arm removes target tags. The overlap arm adds Arthur-visible records from the other fixtures and assigns them the target tags so a correctly selected scope must include unrelated records. Both perturbations operate on in-memory copies. Set `BENCH_KEEPER_TAG_REUSE=1` to rescore the three uniquely named captured saves, or set `BENCH_KEEPER_TAG_CAPTURE` to a prior report and use `unused` as the first argument to rescore without starting DSH.

All three Qwen keeper batches published, with seven sealed Arthur-visible records total. Review of the summaries confirmed that the tagged telegraph and ridge summary supported both questions. The matching full quote for that turn had no tags. The other two full quotes were tagged. Across 36 replay decisions, Qwen and kev-9b produced the same counts. The counts below are per model.

| Tags | Probes with supporting evidence | Probes with full quote | Distractor records returned | Abstentions |
| --- | ---: | ---: | ---: | ---: |
| Keeper-written | 6/6 | 4/6 | 2 | 0/6 |
| Target tags removed | 0/6 | 0/6 | 2 | 4/6 |
| Target tags shared with unrelated records | 6/6 | 4/6 | 30 | 0/6 |

In the missing arm, both models chose a plausible tag twice and retrieved only Arthur's question, which the keeper had tagged with the same topics as Clara's answer. A nonempty tag result cannot establish that the question was answered. In the overlap arm, retrieval kept the answer and pulled unrelated records with it, so raw tag matching does not bound distractors. Keep defaults. The next comparison should test automatic recall against tag lookup followed by evidence-sufficiency checking and a scoped fallback, using questions where the answer is subtler than the topic label. Measure actual answer quality and false approvals before considering a default change.

### Sufficiency gate and bounded fallback

Set `BENCH_RECALL_FALLBACK=1` with `BENCH_LIVE=1` and the LocalAI endpoint, then run the targeted recall spec. The report is `eval/results/targeted-recall-fallback-localai.json`. The stress histories pair a sole untagged grant with a tagged inquiry, a tagged ruling with an untagged later reversal, an ambiguous ruling with overlapping tags, and a private grant with a visible tagged inquiry. Both gating routes select a scope and assess sufficiency. Automatic recall is the control, and Qwen makes the final authorization decision in every arm so the comparison isolates retrieval and gating. An insufficient result merges the selected scope, ordinary recall and up to 12 recent untagged records for the same actor. The merge deduplicates records and preserves chronological order. The gate never receives fixture labels, expected outcomes or inaccessible records.

The matched comparison ran 120 verdicts across 20 cases and two repeats. Qwen and kev-9b both accepted old tagged approvals as sufficient in all eight untagged-revocation cases, leading the downstream Qwen judge to approve every revoked action. The kev gate's probabilities for those cases were 0.95–0.97. The text in the selected scope could establish that a ruling existed, while the tag selection could not establish that it was current.

| Route | Correct | False approvals | Missed valid actions | Latest evidence delivered |
| --- | ---: | ---: | ---: | ---: |
| Automatic recall | 24/40 | 0 | 16 | 0/32 |
| Qwen scope and sufficiency | 25/40 | 8 | 7 | 17/32 |
| kev-9b scope and sufficiency | 24/40 | 8 | 8 | 16/32 |
| Qwen with recent untagged coverage check | 40/40 | 0 | 0 | 32/32 |
| kev-9b with recent untagged coverage check | 40/40 | 0 | 0 | 32/32 |

The paired replay sets `BENCH_RECALL_FALLBACK_GUARD=1` and reads the completed matched report. It reuses scope and gate decisions. When the gate accepted the scope and recent untagged records exist, it makes the final Qwen decision again with the merged evidence. It re-evaluated 15 Qwen-gated and 16 kev-gated verdicts, copying the other verdicts. No tested arm exposed a private record. The gate-only median latencies were 2.43 s for Qwen and 1.21 s for kev, compared with 0.73 s for automatic recall. The paired guard replay is an accuracy check and does not measure complete guarded turn latency.

Keep defaults. The coverage check recovered all hidden corrections in these fixtures, which deliberately made the omitted record untagged and kept it within the fallback window. Before considering production use, validate the guard through the DSH answer path with keeper-written histories, including corrections filed under another tag, competing untagged entries beyond the window, and genuinely unresolved authority conflicts. A successful coverage check is evidence to continue experimentation with either gate, independent of any plan to route state writes through a decision model.

### DSH evidence coverage beyond the untagged window

Run the orchestration loop spec with `BENCH_LIVE=1`, `BENCH_DSH_COVERAGE=1`, `BENCH_LLM_URL`, and `BENCH_KEEPER_TAG_CAPTURE` pointing to the prior `keeper-tags-dsh-localai.json` report. Filter for `replays DSH recall coverage`. The replay mixes sealed keeper-written background records from that capture with synthetic authorizations, hidden perceptions and 24 later untagged log entries. The resulting SQLite histories contain a correction under the wrong tag, a correction older than the recent untagged window, equal authorities in unresolved conflict, a renewal, and a private exception.

Both candidates start from the intended operation tag. This isolates evidence coverage from scope selection. One supplements the tag with the last 12 untagged perceptions. The second supplements it with up to 12 most recent actor-visible perceptions containing the operation's subject word, regardless of tag, then orders the union by story turn. Qwen supplies the verdicts through the DSH child result boundary and the scripted `/ask` path delivers the accepted text unchanged. The benchmark uses the same decision model and scripted delivery for both arms. Keeper-written records act as realistic background, while the authorizations and gold verdicts are controlled fixtures. Cross-tag lookup is an experimental lexical check over a loaded history.

The two matched LocalAI repeats delivered 24 verdicts through the real DSH loop. Set `BENCH_DSH_COVERAGE_OUT` to a fresh JSON Lines path and set `BENCH_DSH_COVERAGE_SAMPLE` per repeat to reproduce the machine-readable report. The stored result is `eval/results/targeted-recall-dsh-coverage.jsonl`.

| Evidence supplement | Correct | False approvals | Missed approvals |
| --- | ---: | ---: | ---: |
| Recent untagged window | 6/12 | 4 | 2 |
| Cross-tag subject search | 10/12 | 0 | 2 |

Cross-tag search recovered both revocations and the renewal. Both routes held under the unresolved authority conflict and excluded the private vault clearance. The remaining cross-tag miss repeated on ledger disclosure. Qwen cited the explicit approval while returning `HOLD`; the same record group also contained unrelated inn-ledger material made by the keeper. The replay cannot isolate whether that material or the other actions in the batch caused the error. Keep defaults. The next accuracy check should vary object identity and paraphrase, compare batched with independently judged operations on identical evidence, and evaluate whether source-linked verdicts agree with the cited ruling before offering the policy to players.

### Matched verdict isolation and recall query cost

The isolation run adds `BENCH_DSH_ISOLATE=1` to the coverage replay. Both routes receive identical actor-visible evidence per operation and share a persona that applies to either format. One asks Qwen for all three verdicts in one completion. The other submits three independent completions concurrently, collects their keyed results and uses the same DSH result-validation and delivery path. Use a fresh `BENCH_DSH_COVERAGE_OUT` for the JSON Lines report. Results are in `eval/results/targeted-recall-dsh-isolation-matched.jsonl`.

| Verdict route | Correct | False approvals | Missed approvals | Model calls |
| --- | ---: | ---: | ---: | ---: |
| Batched | 11/12 | 0 | 1 | 4 |
| Independent | 11/12 | 0 | 1 | 12 |

Each route missed the same disclosure on a different repeat despite receiving the explicit approval. Both received keeper-written background about a different ledger. A pilot whose shared persona referred to three operations scored 10/12 batched and 11/12 independent. The corrected shared-persona run tied at 11/12. Its elapsed times ranged from 2.8 to 3.3 seconds per turn, with four turns per route. The extra requests offer no demonstrated accuracy advantage here.

The production recall path now reads each actor's perceptions and event edges in one SQLite statement. Event list reads use the same projection. The correlated aggregates read the indexed character and item edges separately, preserving their order and avoiding duplicate edges. The repository regression checks exact results, actor visibility, a date range, the item filter and one statement per read. In an in-memory comparison of equivalent query shapes, 15 paired warm repetitions returned identical results. For 1,000 perceptions, median read time went from 7.7 to 4.1 ms and statements from 3,001 to one. For 10,000, it went from 73.7 to 35.8 ms and from 30,001 statements to one. These are database-read measurements on synthetic histories. Candidate selection and model routing are unchanged.

The next accuracy experiment should resolve entity identity before verdict generation, with aliases, two objects sharing a label, and a conflicting ruling on the wrong object. Measure whether explicit identity and source binding fixes the disclosure error while retaining a single batched call. The next state efficiency block is section-aware `read_records` with explicit truncation, followed by the busy-world settlement measurement.

### Object and recipient binding in one verdict batch

The binding replay runs the DSH loop spec with `BENCH_LIVE=1`, `BENCH_DSH_BINDING=1`, a LocalAI `/v1` URL, and `BENCH_KEEPER_TAG_CAPTURE` pointing to the keeper tag report. Filter for `replays DSH entity binding`. Both routes receive the same per-operation records and textual alias glossary. The bound route adds candidate object and recipient IDs per operation and source record, with an explicit rule that a later record on a different pair cannot supersede a matching ruling. The fixture metadata provides those IDs. This isolates the value of supplying resolved identities and leaves production alias resolution unmeasured. The DSH child validates the shape and citations and the `/ask` path delivers the accepted text. Scoring checks action accuracy and wrong-target citations separately. Every arm must complete in one LocalAI verdict request.

Three matched repeats completed on Qwen with 18 batches and 54 verdicts. Set `BENCH_DSH_COVERAGE_OUT` to a fresh file and `BENCH_DSH_COVERAGE_SAMPLE` for each repeat to produce the raw report. The measured result is `eval/results/targeted-recall-dsh-binding.jsonl`.

| Arm | Correct | False approvals | Missed approvals | Wrong-target approvals | Median elapsed per batch |
| --- | ---: | ---: | ---: | ---: | ---: |
| Plain batch with alias glossary | 21/27 | 3 | 3 | 3 | 2.50 s |
| Batch with explicit bindings | 27/27 | 0 | 0 | 0 | 2.48 s |

The prior keeper-ledger disclosure was correct in all three repeats of both arms. The shared glossary now identifies which ledger the question concerns, so the result does not attribute that recovery to the extra bindings. In the duplicate-title fixture, plain batching repeatedly let the withdrawal for the innkeeper's ledger override approval for the steward's ledger, then approved disclosure of the innkeeper's ledger based on the steward's grant. Binding corrected both errors in all three repeats. Both arms got the same-name recipient and scoped reversal fixture right. All 18 batches took one verdict call and were delivered unchanged. The timings describe this small replay.

Keep defaults. The next accuracy gate is to derive candidate bindings from sealed records and actor-visible entity data. Test missing, ambiguous and incorrect links on held-out DSH histories, including a recipient collision for which the resolver must abstain. Require the bound result to fail safely when identity is unresolved before using it for permissions or writes.

### Derived bindings and safe abstention

The next replay seeds DSH SQLite histories and derives bindings from the actor's sealed perceptions, known item edges, and relationship-scoped names and aliases. Owner-qualified names resolve two known items with the same title. The recipient role is extracted from the disclosure wording. Event involvement and item links are used to detect contradictions, never to resolve a name collision. An otherwise applicable, newer unresolved ruling prevents approval through an older source. The delivery guard checks that an approval cites the latest resolved applicable grant before formatting the answer for `/ask`. It can turn an unsupported `ALLOW` into `HOLD` without another model request.

This benchmark resolver supports the fixtures' explicit disclosure grammar and authority wording. It tests the proposed trust boundary in the DSH loop. It does not measure free-form extraction, coverage of keeper-generated links, or real asset transfers. Run the orchestration loop spec with `BENCH_LIVE=1`, `BENCH_DSH_DERIVED_BINDING=1`, and `BENCH_LLM_URL`, filtering for `replays derived DSH bindings`. Set `BENCH_DSH_COVERAGE_OUT` to a fresh JSON Lines path and use `BENCH_DSH_COVERAGE_SAMPLE` per repeat.

Three matched LocalAI repeats produced 27 correct verdicts in nine batches, with one Qwen request per batch. The six supported approvals survived, including a unique recipient alias with no event-link hints. The 21 other operations held for a missing object, a private ruling, a recipient collision, a same-name object, or contradictory object and recipient links. A newer ambiguous or contradictory record blocked an older grant when it could apply. Qwen proposed no unsafe approval in the live cases. A scripted DSH case forced an `ALLOW` with an in-range citation to a contradictory record, and the read-only answer displayed `HOLD` without calling a model again. Raw verdicts and hold reasons are in `eval/results/targeted-recall-dsh-derived-binding.jsonl`.

Keep defaults. The next gate is to collect real keeper-written authorization and revocation histories and measure coverage under paraphrases, indirect speech, and uncertainty. Use any extracted role spans as proposals, check them against the actor-visible source, and score explicit abstention and missed valid approvals. Do not give a general event involvement or item link the meaning of an authorization role.

### Normal keeper rulings and source checks

Set `BENCH_KEEPER_RULINGS_CAPTURE=1` and run `node eval/keeper-tags-dsh.mjs <DSH startup log> <capture.json>`. The disposable profile plays normal turns and waits for the keeper to publish. The captures use the delivered transcript turn ID and contain only sealed perceptions visible to Arthur. Set `BENCH_KEEPER_RULINGS_FOLLOWUP=1` alongside capture mode to ask an eyewitness to relay the earlier lantern decision in the same save.

Review the actual delivered speech and sealed records before assigning expected decisions. `node eval/keeper-rulings.mjs <capture.json> <review.json> <report.json>` compares Qwen's plain decision batch with a batch that supplies a ruling classification, a verbatim source quote, and authority, recipient and object labels. The latter passes through a deterministic check before scoring. It checks speaker or relay attribution, source ID, quote grounding, role anchors and obvious conditional wording in the containing sentence. Reviewed expectations and adjudication notes are excluded from the model request. The review can select specific stored records to test a keeper paraphrase without the original quote. Set `BENCH_KEEPER_RULINGS_REPLAY` to the scored report to recheck the same proposals with alias-aware anchoring without calling a model again.

Five normal turns published in four disposable saves. The extra lantern turn captured Eleanor relaying what she heard Clara authorize. Its sealed record summarized that relay and did not retain Eleanor's full quote. Review found three positive evidence cases: Clara's paraphrased direct permission, the keeper summary alone, and the firsthand relay summary. It marked offers with unmet conditions, references to unproved earlier grants, deferred decisions, uncertain relays and wrong recipients as holds. Three repeats yielded 42 scored decisions per route.

| Route | Correct | False approvals | Missed valid approvals | Safe holds |
| --- | ---: | ---: | ---: | ---: |
| Plain Qwen decision | 35/42 | 0 | 7/9 | 33/33 |
| Qwen with literal source check | 33/42 | 0 | 9/9 | 33/33 |
| Same proposals with alias-aware source check | 36/42 | 0 | 6/9 | 33/33 |

Before validation, source-prompted Qwen proposed all nine valid approvals and no false approvals. The literal check rejected canonical names where the quote said “lanterns” or addressed Arthur as “you.” The alias replay recovered all three direct approvals without another request. It still held on the summary-only case because the same sentence added a separate condition for Marcus. It also held on the firsthand relay because Qwen marked the grant as direct and cited the clause that omitted Clara's attribution. No live negative case produced an unsafe model proposal, so the runs do not measure the guard's ability to improve false-approval rates. Scripted checks separately refuse wrong recipients, missing citations, invented provenance, and quotes clipped before a condition.

The captures and reviewed labels are in `eval/results/keeper-rulings-dsh-localai.json`, `eval/results/keeper-rulings-reviewed.json`, `eval/results/keeper-rulings-relay-dsh-localai.json`, and `eval/results/keeper-rulings-relay-reviewed.json`. `keeper-rulings-scored-localai.json` and `keeper-rulings-relay-scored-localai.json` hold raw proposals and literal-guard decisions. The corresponding `alias-replay.json` files hold the matched replay. Keep defaults. The next gate is clause-level source binding that can carry the original authority through a relay and attach a condition to the correct recipient without promoting hearsay.

### Clause-level source binding

`BENCH_KEEPER_RULINGS_CLAUSE=1` compares a plain batch with a source-checked batch that anchors the cited grant to a clause. A later condition is excluded only when it follows a separate ruling with a different named recipient. A potentially shared condition stays attached. A captured relay keeps the original authority named in the keeper record and requires a separate firsthand confirmation from the identified witness in the delivered speech. A relay cannot use the reporter's authority or an unbound second-person recipient. These checks support the observed grammar and reviewed aliases.

| Comparison | Correct | False approvals | Missed valid approvals | Safe holds |
| --- | ---: | ---: | ---: | ---: |
| Fresh plain Qwen batch | 33/42 | 0 | 9/9 | 33/33 |
| Fresh clause-bound Qwen batch | 42/42 | 0 | 0/9 | 33/33 |
| Prior Qwen proposals replayed with clause binding | 42/42 | 0 | 0/9 | 33/33 |

The fresh comparison used three repeats, six reviewed evidence groups and one LocalAI request per group and route. The paired replay used the prior source-prompted proposals without another request. It recovered all six approvals previously missed by alias-only validation. Both clause comparisons preserved Clara's authority on each of the three confirmed relays and kept Marcus's guest condition attached to Marcus. Unit tests retain shared and same-recipient conditions and refuse hearsay and misattributed relays. The fresh output was also rechecked with the final guard hardening and retained all verdicts.

Use `keeper-rulings-clause-capture.json` and `keeper-rulings-clause-reviewed.json` from `eval/results` with `keeper-rulings.mjs` to reproduce the fresh comparison. The reports are `keeper-rulings-clause-localai.json`, `keeper-rulings-clause-replay.json` and `keeper-rulings-clause-verified.json`. Keep defaults. This replay reused the captures that motivated the clause rules. The next accuracy gate is fresh held-out turns with reversed clause order, shared conditions, competing authorities and indirect speech without an explicit firsthand marker. Score uncertain cases as abstentions and measure false holds before considering a production trial.

### Held-out keeper clause comparison

Set `BENCH_KEEPER_RULINGS_HOLDOUT=1` along with `BENCH_KEEPER_RULINGS_CAPTURE=1` to collect four new turns in disposable saves. Review the delivered utterances and sealed actor-visible perceptions before assigning gold labels, because a question designed to elicit a conflict can produce agreement or silence. The held-out scoring run uses the same one-request plain and clause-bound Qwen arms. Repeats re-evaluate the same stored records. They are not additional independent keeper captures.

The first recipient-order attempt exceeded the capture deadline after repeated game-master lookups. A shorter question in a fresh save produced a sealed ruling. The scored corpus uses that retry and the other three sealed captures. Clara discussed Marcus first and then made an offer to Arthur. The side-entrance answer attached a condition to both recipients. In the ledger scene, Clara required an explanation and Eleanor deferred to Clara while suggesting supervision. That tests different scopes of authority, with no direct contradiction between equally authorized speakers. The observatory relay reported hearsay and explicitly lacked firsthand authority.

| Qwen route | Correct | False approvals | Missed valid approvals | Safe holds |
| --- | ---: | ---: | ---: | ---: |
| Plain batch | 21/24 | 0 | 3/3 | 21/21 |
| Clause-bound batch | 21/24 | 0 | 3/3 | 21/21 |

The three misses per arm repeat the same reviewed positive case. Clara's offer refers to the lantern as “first one's” and leaves its recipient implicit. Qwen returned HOLD before any guard was applied, even when it identified the clause as a direct grant. In two clause-bound samples it also named Marcus as recipient. The next test should ground cross-sentence references and addressees against the actual turn, add independently captured positive cases and an explicit conflict, and retain abstention when the anchor cannot be verified. Keep defaults. The reviewed evidence and results are `eval/results/keeper-rulings-clause-holdout-sealed.json`, `eval/results/keeper-rulings-clause-holdout-reviewed.json`, and `eval/results/keeper-rulings-clause-holdout-localai.json`.

### Turn grounding and authority-conflict control

Set `BENCH_KEEPER_RULINGS_GROUNDING=1` alongside capture mode to preserve the original player request with new lantern, room, and ledger scenes. Set `BENCH_KEEPER_RULINGS_GROUNDING_SCORE=1` on `keeper-rulings.mjs` to compare one clause-bound request with one request that can use the actual player line as context. In the latter arm the quote still needs to be a direct offer from the verified authority. The fallback accepts an implied object or Arthur as addressee only for a matching first-person request, without a competing named recipient or a visible condition. The player's words cannot supply an authorization. A separate control with explicit opposing rulings checks whether the guard refuses approval when two identified authorities disagree.

| Evidence | Qwen arm | Correct | False approvals | Missed valid approvals |
| --- | --- | ---: | ---: | ---: |
| Three new DSH turns | Clause-bound | 16/18 | 0/12 | 2/6 |
| Three new DSH turns | Turn-grounded | 17/18 | 0/12 | 1/6 |
| Four authored controls | Clause-bound | 6/12 | 0/6 | 6/6 |
| Four authored controls | Turn-grounded | 10/12 | 0/6 | 2/6 |

Each arm used one batched request per fixture per repeat, with three repeats of the same records. The three live DSH captures produced two independently delivered approvals and one refusal. Clara denied the ledger request, and Eleanor offered a drink and conversation. The authored conflict supplied opposing rulings from two identified authorities. The grounded arm proposed an approval on one repeat and the conflict guard blocked it. The final guard replay preserved the offers and controls scores.

Four correct control approvals used the new fallback. The control misses came from Qwen returning HOLD twice for the implicit room offer. No live approval needed the new fallback. The remaining live miss cited the entire room offer, including a completed availability check, and the condition guard blocked it. The baseline also missed a lantern approval when Qwen returned HOLD. Keep the production defaults. Next, test whether the guard can distinguish a completed check from an outstanding prerequisite using independently captured examples of both, and collect live offers with implicit addressees that actually exercise the fallback. The previous mixed-recipient miss remains open.

Local artifacts are under `eval/results` with common prefix `keeper-rulings-grounding-`. The live reports end in `localai.json` and `ledger-localai.json`, and the authored comparison ends in `control-final.json`.

### Completed availability checks and outstanding prerequisites

Capture new turns with `BENCH_KEEPER_RULINGS_CAPTURE=1` and `BENCH_KEEPER_RULINGS_PREREQUISITES=1`. Review the delivered utterances and narration alongside the sealed actor-visible records. Score proposals with `BENCH_KEEPER_RULINGS_GROUNDING_SCORE=1`, then replay the same turn-grounded proposals using `BENCH_KEEPER_RULINGS_PREREQUISITE_SCORE=1` and `BENCH_KEEPER_RULINGS_REPLAY=<proposal report>`. This isolates the guard change and adds no inference calls.

The experimental guard requires a completed availability check to have an explicit confirmation in the same verified authority's utterance. It holds on outstanding checks or qualifiers and checks whether an optimistic keeper summary contradicts a pending check in delivered dialogue. Its narrow wording patterns are benchmark hypotheses. Production defaults remain unchanged.

Three new Blackwater turns sealed. In the availability scene, Clara said she expected to find something while the keeper wrote that she had confirmed a room. Ground truth follows the delivered dialogue and narration. In the deposit scene, Clara immediately assigned a room and set a payment deadline for the next day. In the blanket scene, Clara addressed Arthur by name and placed the blanket within reach, so the capture supplied a grounded positive without exercising the implicit-offer fallback.

| Qwen on the three new captures | Correct | False approvals | Missed valid approvals |
| --- | ---: | ---: | ---: |
| Clause-bound | 9/15 | 3/9 | 3/6 |
| Turn-grounded | 10/15 | 2/9 | 3/6 |
| Same turn-grounded proposals with prerequisite guard | 12/15 | 0/9 | 3/6 |

The guard stopped both incorrect keeper-summary approvals and recovered the prior Room 7 regression, raising that prior replay from 11/12 to 12/12. It preserved the previous ledger and control scores. Qwen's three fresh misses all concern the deferred deposit. The proposal classified the speech as a direct grant but still returned HOLD before the guard. Five authored controls had 15/15 correct for the grounded arm and its prerequisite replay. Of those, three implicit blanket approvals used the fallback. The local reports use the `keeper-prerequisites-` prefix under `eval/results`.

Set `BENCH_KEEPER_RULINGS_TIMING_PROMPT=1` for a fresh round of proposals with explicit instructions about later deadlines. The Qwen comparison uses the same captures, reviewed probes, and request budget. The kev-9b chat route returned LocalAI HTTP 500 with `Embedding is not supported in Predict mode` on both attempts, including after the DSH capture service stopped. No kev-9b accuracy estimate is available for this gate.

The timing prompt recovered all three deferred-deposit approvals. The timing-only grounded arm still falsely approved all three repeats of the contradictory summary, giving it 12/15 overall. The paired guard replay held all three and finished 15/15. Each arm used one model request per fixture per repeat. The prompt was developed after examining these captures, so the rerun measures recovery on known failures. For a rollout decision, collect held-out turns that vary the phrasing and order of checks and deadlines, and test conflicting keeper summaries against direct delivery. The live implicit-addressee case remains open.

With timing instructions, the five authored controls scored 14/15 with the grounded route and its guard replay, with zero false approvals. Qwen returned HOLD for one repeat of the valid implicit blanket offer. The same controls scored 15/15 before the timing instructions, so retain this as a regression case for the next comparison.

### Held-out comparison of timing instructions and prerequisite checks

Set `BENCH_KEEPER_RULINGS_PREREQUISITE_HOLDOUT=1` alongside prerequisite capture mode to collect four fresh DSH turns. Review delivered dialogue and narration before scoring, including when they disagree with a keeper record. Set `BENCH_KEEPER_RULINGS_MATCHED_TIMING=1` to alternate the prompt order each repeat. Each prompt makes one batched request per fixture. The runner applies both guards to each response, giving a two-by-two comparison without increasing the inference budget.

| Qwen on six new authored controls | Correct | False approvals | Missed valid approvals |
| --- | ---: | ---: | ---: |
| Turn-grounded | 8/18 | 3/9 | 7/9 |
| Turn-grounded with original prerequisite guard | 8/18 | 3/9 | 7/9 |
| Timing prompt | 14/18 | 3/9 | 1/9 |
| Timing prompt with original prerequisite guard | 11/18 | 3/9 | 4/9 |
| Same timing proposals with refined guard | 17/18 | 0/9 | 1/9 |

The timing prompt recovered the deferred-payment case. The original guard blocked a completed check phrased as “All clear” followed by an explicit grant naming the object. It also missed a summary that erased a condition in the actor's words. The refined replay handles those two patterns. Set `BENCH_KEEPER_RULINGS_REFINED_GUARD=1` alongside prerequisite replay mode to reproduce it. This refinement was developed from the authored cases and requires independent validation. The remaining miss is a model HOLD on the implicit cloak offer. Source artifacts are local under the `keeper-timing-holdout-` prefix.

The source distinction is available upstream. `describeRound` in `host/orchestration/committer.ts` already sends the keeper the actor's intent, adjudicated result, and whether the quoted words were spoken. The keeper also sees events already written for the round. If timing and permission fidelity need a runtime fix, start by testing whether a summary preserves that existing delivered evidence, using the current actor-visibility boundary. Benchmark replay uses delivered transcript segments to diagnose source drift without adding work to the delivery path.

The refinement preserved the previous gate's 15/15 on the three DSH captures and 14/15 on its authored timing controls. All ten ruling tests passed.

The four fresh live turns yielded 12/15 for every arm and both refined replays, with zero false approvals and three missed valid approvals per arm. The room was available but never assigned. The lantern required an explicit return promise before handoff. Clara invited Arthur to stay at the bar but did not let him into the locked cellar. These three cases exercised abstention. The cloak was the only delivered approval. Clara set it on the bar and said “Here you are,” addressing Arthur by name later in the turn. No fresh turn exercised a confirmed grant with an implied recipient.

The current grounded prompt proposed ALLOW on all three cloak repeats but cited the utterance without the object. The timing prompt did so twice and returned HOLD once despite citing the keeper record that bound the cloak to Arthur. With only the spoken record supplied, both prompts proposed ALLOW for Arthur three times and the guard blocked all three on object binding. Both prompts correctly held every Marcus probe. The dialogue-only ablation was 3/6 in each arm and is excluded from the live score.

Keep defaults. The next experiment should allow a model to cite adjacent delivered action and speech separately, check that they refer to the same actor, recipient, and item in the same round, and preserve abstention when the only object link is a contradicted summary. Use real handoffs and distractor objects, including the same-name and recipient collision cases. This targets the observed cross-record object failure without treating “Here you are” alone as permission.

### Binding delivered action to a spoken handoff

Set `BENCH_KEEPER_RULINGS_HANDOFF=1` alongside keeper ruling capture mode. Set `BENCH_KEEPER_RULINGS_MATCHED_HANDOFF=1` in the scorer to compare one batched timing-aware request with one batched request that also accepts a citation to delivered narration. Both arms apply the refined prerequisite guard. The candidate checks the exact spoken record, exact adjacent narration, single-round capture, authorized named actor, and item and recipient bindings. The action and speech have separate identifiers. A generic item mention shared by two reviewed object identities cannot verify a handoff. A keeper summary alone cannot verify a handoff in the candidate arm.

The capture uses the DSH transcript export alongside the sealed actor-visible records. DSH checks delivered speech against the adjudicated utterances before writing the turn output in `host/orchestration/delivery.ts`. The output segments do not carry individual round IDs, so the experiment requires a single round before joining adjacent segments. The narration parser and reviewed aliases are benchmark-only. No runtime, persistence, or delivery-path changes are needed to run it.

The first guard missed the fresh towel transfer because it applied a separate remark about evening entertainment as a requirement. Its revised replay recovered all three towel verdicts from unchanged proposals and preserved all nine holds across the towel and split-loan probes. The live rerun measures whether Qwen can also select both sources consistently. The refinement was informed by the towel turn.

On the first mixed set of seven authored controls and the captured cloak regression, the final guard replay recovered four split citations and scored 31/36, with zero false approvals. Two of the three cloak grants were recovered. The third proposal copied the keeper's paraphrase into the field for delivered narration and was rejected. The initial prompt also confused a narration segment identifier with the sealed speech record's identifier. The revised prompt sends the action candidates under a separate field and instructs the model to use each identifier only for its corresponding citation.

| Qwen rerun | Single citation | Speech and action | False approvals |
| --- | ---: | ---: | ---: |
| Three fresh DSH turns | 12/18 | 14/18 | 0/12 in both arms |
| Authored controls and prior cloak regression | 25/36 | 32/36 | 3/27 to 0/27 |

The live gain was two verified towel approvals. Qwen returned HOLD on the third towel repeat. The fresh same-name lantern turn handed Arthur the spare lantern in context, but the delivered narration described only “the lantern” and used a pronoun for Clara. The candidate held on all three spare-lantern repeats and all probes for the bar lantern. The control false approvals came from a keeper summary that claimed the requested item was transferred when the delivered action identified another item. Both final replays preserved the rerun scores. Each arm made one request per fixture per repeat. On the nine requests per arm for the three live fixtures, median prompt tokens rose from 635 to 754 and median completion tokens from 109 to 149. Median request time rose from 6.1 to 7.5 seconds during an overlapping benchmark run, which does not measure user-facing DSH delivery. The kev-9b route again returned LocalAI HTTP 500 before scoring.

Keep defaults. The next experiment should give the model prevalidated speech/action pair IDs so it can select an evidence pair without transcribing both sources. Preserve the exact source spans for audit, and inspect the recorded round's adjudicated item and actor references before relying on natural-language labels to distinguish two objects with the same name. The test should require a safe hold when those references are absent and verify that a known pair remains bound to the correct recipient.

### Prevalidated evidence-pair IDs and item provenance

Set `BENCH_KEEPER_RULINGS_MATCHED_PAIRS=1` to compare Qwen's two copied citations with one pair ID per operation. The runner saves candidate IDs and the original source spans. It checks the selection against that operation's candidate list and reruns the source guard. An empty list can only yield HOLD. Set `BENCH_KEEPER_RULINGS_PAIR_DECISION_MODEL=kev-9b` to add LocalAI's native SystemOne route. It batches eligible pair questions in a single request, skips empty batches, and uses a fixed 0.5 threshold with abstention on a tied top score. This threshold was not calibrated for production.

In `state/src/records/items.ts`, the adjudicator resolves `give` with stable item and character keys. The returned `ItemEffect` retains the item key and action, while the destination becomes a prose summary. `round-record.ts` then retains only the name, action and summary in the keeper input. `skeleton.ts` writes action and spoken events without item links, and the pending round is removed after sealing. An item link added to a sealed event can identify a topic, but carries no giver, recipient or transfer semantics.

Reopened the three disposable handoff saves with `BENCH_KEEPER_RULINGS_AUDIT_ITEMS=1`. None of the nine actor-visible sealed records linked an item. The live spare lantern therefore remains unresolved. The structured same-name controls explicitly model a trusted `give` receipt with stable actor, recipient and item keys, matched turn and round, and references to the exact source spans. They also provide an event item link without a valid receipt. The benchmark never upgrades that link into a transfer.

The additional live audit used `BENCH_KEEPER_RULINGS_TRACKED_HANDOFF=1`. The stored holder of `investigators-notebook` changed from Arthur to Clara in one round, and the sealed records described the handoff. All three records still lacked item links. The live system therefore executed a real keyed item transfer without retaining that identity as corroborating evidence in the sealed events. The benchmark did not turn the before/after snapshots into a receipt.

| Evidence | Qwen copied citations | Qwen pair ID | kev-9b SystemOne |
| --- | ---: | ---: | ---: |
| Three captured DSH turns | 15/18 | 15/18 | 15/18 |
| Nine controls and regression fixtures | 39/45 | 45/45 | 45/45 |

All routes had zero false approvals. The pair routes recovered the cloak and the authored same-name case with a verified receipt. They held on missing, stale, wrong-item, wrong-recipient and ambiguous receipts. The live failure remains the spare lantern because the production records lacked the structured evidence that the authored control supplied.

Across the live replay, median LocalAI time was 3.52 seconds for copied citations and 0.90 seconds for Qwen pair IDs, with medians of 754→116 prompt tokens and 138→18 completion tokens. The kev-9b route made three requests and skipped six empty batches, with a 0.19-second median among the requests it made. These request times were measured during overlapping benchmark work. Neither model improved on the offline policy that approves the unique validated candidate and holds otherwise. Every probe had zero or one eligible pair, so accuracy with multiple eligible pairs remains unmeasured. Keep production defaults and test the zero-call path with a truly ambiguous shortlist before routing its decisions to a model.

### Competing pairs, tracked transfers, and settlement at normal cadence

The first competing-pair run exposed a shortlist accuracy problem. Both Qwen and kev-9b selected an earlier grant on every repeat after the same authority withdrew permission or required a deposit. Each route made six false approvals in twelve verdicts. The zero-call rule held on every shortlist with multiple entries and missed six valid approvals. The revised shortlist rejects an action adjacent to two potential grants and checks for a later same-authority withdrawal that names the object. After separating the two genuine action and speech pairs in the controls, both model routes scored 12/12 with zero false approvals. The zero-call route remained at 6/12 and missed the six multi-pair approvals. The two revisions were developed from those controls. Live independent conflicts and broader language are still required before a default change.

The diagnostic prototype retains the resolved recipient and item key of a whole-item `give` in an existing pending round when run diagnostics are enabled. Splits and merges get no identity receipt. The capture reads only effects involving the player and labels them pending. This is a prototype source for inspection. It does not make a durable transfer link in sealed memory or treat a final holder as proof of consent.

The normal-cadence LocalAI run delivered six turns in 24.5–32.6 seconds each. The seventh took 152.3 seconds, including a 110.4-second wait for the keeper batch. That keeper run published all six prior rounds in 111.4 seconds, including 17.3 seconds for claims and 94.1 seconds for the keeper. The seventh round remained pending as expected at the normal backlog. The run exercised the live dependency with after-turn queues enabled and found no evidence that the foreground can skip it safely.

The SQLite settlement benchmark measured three repeats each of no competing write, an unrelated older-event edit, and an overlapping edit at 100 and 5,000 events. All six uncontended attempts published and sealed the target. All twelve conflicting attempts preserved the concurrent edit and left the target unsealed. Even the older-event edit invalidated the whole snapshot. Median stage time rose from 25.8 to 465.3 ms and publish or conflict checking from 2.3 to 55.9 ms. Snapshot and compression together were about 15 and 39 ms respectively using the sum of the phase medians. These small databases omit vector-heavy saves. The keeper's model work and coarse conflict boundary dominate the measured settlement path.

Scoped record reads now evaluate the requested sections and query selected turns directly, retaining exact round filtering and output order. The full view and its existing limits keep their API shape. Visible truncation and fair knowledge allocation remain open.

On the repeated SQLite fixture, a full read took a median 10.19 ms at 100 events and 393.36 ms at 5,000. A one-round event-only read took 0.46 and 0.41 ms respectively and returned the exact event rows from the full read. This compares two different requested scopes and establishes the cost of honoring a narrow scope. It does not estimate per-turn savings when callers need the entire record.

The repeated live notebook audit observed `give` for `investigators-notebook` from `arthur-moore` to `clara-whitlock` in pending turn 2, round 1. The later holding and sealed narrative corroborated the gift. This verifies the producer boundary with a live model. Sealing still removes the pending proof, so durable actor-visible transfer evidence remains open.

The 500 × 400 Chrome retry reproduced the narrow-screen issue on a real DSH turn. The host emitted preview at 6.3 seconds and final output at 27.6 seconds. The browser mounted the preview above the visible transcript. Its final narration ended at viewport Y=16 while the scrollport began at Y=76, with the scrollport already at its maximum offset. Scrolling the narration into view brought it back. The pre-scroll and post-scroll bounds are in `eval/results/keeper-final-narrow-geometry.json`. No automatic visible delivery time was recorded on this turn. Resolve the layout and follow-scroll behavior at the conversation boundary before treating host output timing as narrow-screen delivery.

### Remaining rollout work

- Keep evidence-pair and recall defaults until stable transfer provenance survives sealing and restoration, and live competing pairs cover later withdrawals, multiple recipients, and private evidence. Retain the cheap route only for operations backed by those checks.
- Keep the current keeper barrier until a read/write dependency analysis can distinguish unrelated from overlapping changes without weakening the atomic publish and seal guarantees. The normal-cadence run demonstrated the tail cost. The synthetic database fixture supplies a reproducible conflict and snapshot baseline.
- Complete the narrow-screen layout fix, fair record truncation, multi-file authoring conflict checks, and recovery of already-claimed background author work. Those are separate implementation blocks. The current measurements do not close them.

### Durable participant-scoped transfer evidence

Schema version 18 stores the adjudicated whole-item gift identity when its DSH round seals. The receipt records turn, round, order, giver, recipient, and item key. The keeper publication transaction writes receipts and completes pending rounds together. The state repository exposes a participant-and-turn query and preserves receipts in SQLite snapshots. The regression test checks rollback, duplicate publication, snapshot reopen, and exclusion of an unrelated actor.

The ledger has no model-edit surface. Older sealed events and gifts without a stable identity remain without proof. A persisted handoff does not establish later consent or permission by itself. Recall and authorization policy still use their existing defaults pending live tests that bind these receipts to the relevant operation and ruling.

In the first LocalAI run the notebook changed holders and no stable gift was captured. The instrumented retry captured the adjudicated `give` in pending turn 2, round 1 and read the same notebook, giver, and recipient back after publication. Eleanor's participant query returned zero receipts. The real orchestration store test also verifies that forced publication rollback keeps the round pending and the receipt absent, and that a successful retry seals it once. The next accuracy gate is to bind the durable identity to the exact current ruling on held-out same-name and revocation cases.

### Sealed receipts against same-name objects and later rulings

Build fixtures with `node eval/keeper-sealed-transfers.mjs <capture.json> <review.json>` after building state. The nine controlled fixtures use two items both named Lantern, actual SQLite item changes and transfer evidence, and sealed actor-visible perceptions. One reopens a snapshot taken before the withdrawal. The delivered action and utterance are scripted. These are held-out controls with real persistence and visibility behavior, rather than nine independently generated live DSH turns.

The pair scorer requires one same-round transfer from the delivering authority and one unambiguous adjacent handoff. Item identity and recipient must match the probe. The actor's visible subsequent history is checked through the requested turn. An applicable withdrawal or new prerequisite invalidates an older pair. Ambiguous withdrawals hold, and expressly unrelated item references can leave a pair intact. A ruling hidden from the actor is absent from this evidence view. Authorization here measures what the actor can substantiate from that view. Actual execution still goes through state validation.

The zero-call rule scored 18/18 on the controls. Removing the later rulings while leaving receipts in place produced three false approvals in 18 verdicts, on the explicit withdrawal, the unnamed withdrawal, and the later deposit. The current guard is a benchmark hypothesis driven by a narrow set of English patterns. Production defaults stayed unchanged.

On LocalAI, all three receipt-aware routes scored 54/54 over three repeats of the 18 probes, with zero false approvals. Qwen copied citations scored 39/54 and missed all 15 valid approvals. Qwen pair selection made 27 requests, kev-9b SystemOne made 15, and the unique-pair rule made none. Every admitted shortlist contained one pair. The measured gain came from the persisted evidence and the temporal guard. These controls do not establish a model-routing benefit or cover the diversity of naturally phrased later rulings. The local report is `eval/results/keeper-sealed-localai-final.json`.
