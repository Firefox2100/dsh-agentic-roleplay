# 架构与投递流程独立审查（2026-12-21）

范围：全部架构与投递流程（core host/client/shared、state、prompts、DSH 集成面）。
状态：只读审查——未改代码、未启动服务、未跑基准。
方式：主代理读码 + 4 个只读子代理分面（投递编排 / 状态记忆 / 子代理提示词 / 集成外围），主代理对高优先级发现做了二次读码核验。标 ✅ 的是主代理亲自复核过的；其余来自子代理读码，正文给出证据行，未运行复现。
行号指本次工作区（HEAD f18f822 + 未提交改动）。

---

## 先看这十条（按 价值/成本 排序）

| # | 类别 | 一句话 |
|---|---|---|
| 1 | 正确性 | `contradicts` 反证被当成 `supports` 折叠进信念：衰减、被"已讲过"隐藏（改一处判断即可） |
| 2 | 正确性 | 时间线 `ended`/`delivered` 不进串行队列，`mark`/`move` 跨 await 写回旧对象 → 丢 `endSeq/output` |
| 3 | 失败率 | after-turn 六类后台工作在同类在飞时直接 `return` 丢弃本回合，无提示、不补做 |
| 4 | 速度 | 每个角色每次尝试：独立 backgroundCheck 模型调用 + `submitGate` 强制再提交一次（命中背景时 ~2× 往返） |
| 5 | 速度 | `settle()` 在回合内任何一次 `record_memory` 之后，把下一条 GM 工具调用等成整条 keeper 写入链 |
| 6 | 速度 | 每回合同步整库快照（VACUUM INTO + readFileSync + gzipSync 全在主线程） |
| 7 | 速度/失败率 | keeper 每写一次 = 整库临时副本 + 全库深比较 ×2 + 逐条重放；任何并发写 → 整轮 keeper 作废重跑 |
| 8 | 规模 | recall 每角色 O(全史) 候选 × 逐行 N+1 SQL + 每次读整张 time_log；`read_records` 先全量读再按 scope 裁 |
| 9 | 规模/正确性 | `read_records` 静默截断（knowledge 按人物顺序切 200 条，后段角色知识恒为 0，无 truncated 标记） |
| 10 | 功能 | `readJsonBody` 硬上限 16KB，而 game-master 提示词 15,090 B（JSON 转义后必超）→ 保存提示词 413 |

---

## A. 正确性 / 数据丢失

### A1. `contradicts` 反证被当作「已折叠进信念」（✅）
- 证据：`packages/dsh-roleplay-state/src/sqlite/memory-repository.ts:112-121`（`evidenceIndex` 对**每一行** `folded.set(...)`，`contradicts` 只额外放进 `disputed`）；`packages/dsh-roleplay-state/src/memory/recall.ts:314-318`（`evidence?.folded.has(perception.id)` 决定 `durability = folding`（默认 0.5）并写 `covered`）、`:469-478`（`chooseUncovered` 把 `covered` 命中 `told` 的候选从池中剔除）。
- 影响：belief 被讲述后，作为反证（`relation === 'contradicts'`）的 perception 被衰减、被压制——玩家最该看到的原始反证越来越少出现。
- 建议：`folded` 只在 `relation === 'supports'` 时写入；`contradicts` 只进 `disputed`。补一条同时测 supports/contradicts 的 recall 单测。改一处 if 即可。

### A2. 时间线丢失更新竞态（✅ 读码确认结构）
- 证据：`packages/dsh-agentic-roleplay-core/src/host/timeline/service.ts:116-122`（`delivered` 同步 read→write，不经 `serial`）、`:138-150`（`ended` 同步 read→改→write）、`:168-186`（`mark` 在 174 读，178 `await quiesce`，185 写回旧对象）、`:220-246`（`move` 在 223 读，228-237 连续 await 取消/等空闲/quiesce/forget，239-244 写回旧 `timeline`）；`src/host/orchestration/hooks.ts:199` 在 `turn/end` 时同步调 `timelines.ended(...)`。
- 触发：玩家在回合结束的同一时刻点检查点/回退（`move` 会 `agent.cancel` + `whenIdle`，正是 `turn/end` 发生的路径）。`ended` 写下的 `userSeq/endSeq/startSeq`、`delivered` 写下的 `node.output` 会被旧对象覆盖丢失 → 该回合在时间线上永远"未结束"，回退/分支/转录丢锚点。
- 建议：`delivered`/`ended` 的读改写也进 `serial(chat)`；`mark`/`move` 的 read 放到最后一次 await 之后，或在写前重新 read 并合并。加"move 与 turn/end 并发"的测试。

### A3. 世界文件读改写不按世界串行（中高）
- 证据：`src/host/worlds/world-editor.ts:247-264`（`editWorldCharacter`：读 → `await loadLocations` → `replaceFile`）、`:282-294`（通用 `editEntityFile` 同型）、`:128-137`、`:162-166`（`editWorldNarrationVoice` 直接写 world.json，绕过 `updateWorldFile`）；唯一的队列在 `src/host/worlds/world-file-io.ts:7,13-27`，只覆盖 world.json。作者工具写文件走 `authoring/documents.ts` 的 `atomicWrite`，也不经队列。
- 触发：世界编辑器保存与作者批准后的写入交错（批准窗口很长），后写覆盖先写。`atomicWrite` 只防半个文件，不防丢更新。
- 建议：对 `world.directory` 用 `SerialQueue` 包住所有 replaceFile / updateWorldFile，`editWorldNarrationVoice` 改走 `updateWorldFile`；写前可做内容版本校验。

### A4. after-turn 后台工作会被静默丢弃（✅ 读码）
- 证据：`src/host/orchestration/after-turn.ts:73`（trackVariables）、`:84`（keepErrands）、`:144`（consolidate）、`:159`（strategize）、`:170`（cast）、`:239`（judge）首行都是 `if (... || this.X.has(chat)) return` —— 上一回合同类还在飞时，**这一回合的工作直接丢弃**，无 problem、无补做。只有 reflect（`:44-46,116`）与 plan（`:212`）有 pending 排队。
- 另外：`turn-engine.ts` 的 `stateFor` 在新回合会 abort + delete `pendingSuggestions`；`wantSuggestions` 里 `states.get(chat) !== state` 直接 return → 上一回合建议永久消失（进程重启亦如此）。
- 建议：统一成 "in-flight + 一个 pending(最新 turn)" 模式，或合并去重；丢弃时写 problem/trace；建议 pending 可持久化或允许重新生成。

### A5. Keeper 冲突 = 整轮 keeper 白跑（兼 B7）
- 证据：`src/host/orchestration/keeper-stage.ts:12-55`：`before = live.records()`（整库）；`live.snapshotTo(path)` 建整库草稿；`publish` L44-49：`!isDeepStrictEqual(live.records(), before)` → `throw KeeperSnapshotConflict`，否则把每条 `live.edit(...args)` 在 live 上重放并与草稿结果深比较。`turn-engine.ts` catch 到该错误直接 `return`（不计数、不 completeCommits，rounds 留 pending，下次重来）。
- 触发：`background.concurrent=true`，或玩家/工具在 keeper 运行（最多 60 次模型调用）期间改任何记录——即便改的是无关表，也整轮作废重付一次 claims+keeper 的模型钱。
- 建议：按表/按行版本号的写时冲突检测（只校验被它改过的行）；或让所有 records 写者共用 per-chat 串行；把 publish 的逐条重放包进一个事务。

### A6. `read_records` 静默截断，无 truncated 标记（✅ 结构）
- 证据：`packages/dsh-roleplay-state/src/records/read.ts:73-77,92` 定义上限（relationships 80 / knowledge 200 / items 100 / engagements 40 / variables 200 / past_beliefs 20）；`:148-184` 各处 `slice`；knowledge 是 `flatMap(characters).slice(0,200)` 按角色顺序切 → 前面人物占满后，后面的角色知识恒为 0。返回结构里没有 truncated/total。
- 建议：返回 `truncated` 统计 + prompt 明示；knowledge 按角色配额或相关度排序；提供按 subject 的过滤参数。

### A7. 摘要折叠 add/remove 不在同一事务（中）
- 证据：`src/host/compaction/chronicle.ts:80,95,123,140-142`（先 `summaries.add`，再 `remove`）；`packages/dsh-roleplay-state/src/sqlite/narrative-repositories.ts:97-115`（add 纯 INSERT，无 upsert）。崩溃/取消后会留下重复 chapter/digest 永久并存；`accountFromEvents` 为 O(n²)。
- 建议：包进 `story.transaction`，按 `(level, fromTurn, toTurn)` upsert，`composeSummary` 去重。

### A8. embedding 填充持旧连接跨 await（中）
- 证据：`src/host/memory/embedding-index.ts:86-99`（`fill` 只解析一次 `found = this.deps.story(chat)`，之后 `await embedder.embed(...)` 再 `found.story.recallIndex...store(...)`）；`restore`/`deleteSession` 会 `closeSession` 关连接；`quiesce` 不等 embedding。
- 触发：回退/分支/删除时恰好有 embedding 在飞 → 写已关闭库、错误被吞，向量丢。
- 建议：每个 await 后重新取 store 并比身份；或 restore/delete 前 `await embedding.idle(chat)`。

### A9. reasoning 的三处缺口
- (a) 思考时上限仍是 kind ceiling：`src/host/agents/child.ts:151-153`（characters/suggestions 的 ceiling = `shortMaxTokens` 默认 2000）、`:369-370`（thinking 时只提升到 `sampling.ceiling`）；之后只有 `committer.ts` 有 `unusedChildTokenLimit` 重试，角色/建议/aside 没有。用户给主模型开高 reasoning（children 继承）时更易截断。（✅ 读码）
- (b) `askAside` 不传 `reasoningEffort`：`src/host/orchestration/aside.ts:54-67` → `thinkingEffort` 回退到聊天 route → 用户设 children `off` 也照样思考。其余调用点都显式传。
- (c) `reasoning.children` 无枚举校验；`supportedEffort` 在未显式配 helper model 时原样返回任意字符串（`child.ts:273-280`）。
- 建议：thinking 用独立更大预算或统一 token-limit 重试；aside 传入 children 设置；按实际 model 校验 effort。

### A10. `hidesAnswers` 一次失败永久全局降级 structured（中）
- 证据：`child.ts:227-249,259-260,518-521`：一次 `ANSWERED_IN_THINKING` 就把 provider/model 加入进程级集合，之后该模型所有 structured 调用都改用 `structured:false`，无 TTL/无重新探测。
- 建议：按 model+schema+TTL 限定，或有限次重新探测；记录降级事件。

---

## B. 时延与浪费（速度）

### B1. 每回合同步整库快照（✅）
- 证据：`timeline/service.ts:94-113`（`begin` 先 `keep` 旧 head）、`:154-162`（`keep` → `state.snapshot`）、`packages/dsh-roleplay-state/src/sessions.ts:185-201`（`takeSnapshot`：`snapshotTo` = `VACUUM INTO`；`gzipSync(readFileSync(aside))`；rename，**全同步**）、`core/src/host/timeline/service.ts:115-131`（delivered 后再 keep，基本每回合一份）；keepSnapshots 默认 30（`shared/settings.ts:449`）。实测 bench DB ≤632KB、gz 30-38KB。
- 影响：现在还好；故事变大后每回合主线程阻塞 linear；30 份整库副本放大磁盘。
- 建议：read+gzip 移出主线程/worker；增量或页级快照；仅在有写时才快照；解压/比较按需。

### B2. keeper 每次写入的整库开销（见 A5）（✅）
- `keeper-stage.ts:14-26`：每次 `write` 都 `live.records()` 全量 + mkdtemp + 整库 `snapshotTo` + `openSessionStore` 新库；publish 再做两次全量深比较 + 逐条重放。
- 建议同上；至少草稿只复制 keeper 会改的表，或改用内存事务/SAVEPOINT 替代文件副本。

### B3. 每角色一次 backgroundCheck + submitGate 强制二次提交（✅）
- 证据：`src/host/orchestration/character-attempt.ts:60`（每个角色 worker 先 `await boundaries.backgroundCheck.check(...)`，独立模型调用）；`character-runner.ts:65-84`（`submitGate`：`let asked = !background` → `background===true` 时第一次提交**必被驳回**加提醒，模型必须再提交一次；重复台词还会再驳回）。
- 数字：rerun 533 helper 调用中 refusal 190（35.7%）；基线 492/1249（39%）。命中背景越多的世界越接近 2×。
- 建议：把背景检查并入角色自己第一步（工具常开，提示词决定是否 recall）；`submitGate` 对 background=true 不要强制二次提交（可先接受，事后校验 recall 结果）；至少别用独立模型调用。

### B4. `settle()` 把后台 keeper 拉进回合内（✅）
- 证据：`turn-engine.ts:645-656`（开头 `if (this.chains.get(chat) !== undefined) await ... await this.chains.get(chat)`）；`:924-932`（`record()` 设 requested，concurrent 时立刻 write）；`src/host/orchestration/tools.ts:170,253,304,394,418,447`（activate/resolve/narrate/expand/introduce/advance 开头都 `await deps.engine.settle(owner.chat, owner.turn)`）。
- 触发：GM 回合内一次 `record_memory` → `write` 起 keeper 链 → 下一条工具的 settle 等整条链（上限 KEEPER_MINUTES=5、maxCalls=60）。即"注意一句话"把后台写变成回合内同步等待。
- 建议：只读路径不 settle；需要读到 keeper 结果的路径用已发布快照/读版本号；只在 `waiting >= backlogRounds` 或显式 requested 时等。

### B5. 首字前串行 await 可并行/移走（中高）
- `hooks.ts:260-267`（next → residency.ensure → runaway.step）、`:284-308`（queryVector 错开、quiesce、unitFree、timelines.begin）、`:329`（folders 磁盘）、`:332-345`（picturesSent/received 历史图片处理）、`:366-385`（`/dream` 分支 await 完整角色子代理）。
- 建议：独立项 `Promise.all`；dream/received 移 after-turn；folders 缓存。

### B6. 每角色重复计算（中高）
- `character-runner.ts:25-39`：每次 run（含重试）重建 `createCharacterTools`、`charactersGiven`、`await store.folders()`、`ownLines`；`:87-90` `ownLines` = `events.list({involving})` 全量过滤后 `slice(-12)`。
- 建议：按回合缓存 folders/工具；`ownLines` 索引 + LIMIT 倒序。

### B7. claims pass 逐条事务且串在 keeper 前（中）
- `claims-pass.ts:150-188`：每条 claim 一次 `story.edit`，links 又逐条；每次重建 claims/events 集合。`:195-216` runClaimsPass 在 committer 里先于 keeper。
- 建议：合成一个 transaction/一次 edit；可延迟到 publish 一并提交。

### B8. 反思按 belief 串行 6 次检查 + 1 次提案（中高）
- `src/host/memory/reflection.ts:560-669`：每个角色最多 6 个 belief 各 `runChild` 一次（注释 "one request each, one after another"）+ 1 次 proposal；默认每 20 回合或换场触发；失败还会 slice 重跑。
- 建议：一次结构化批量检查返回数组；角色间并发；复用已通过结果。

### B9. ledger / prompt 统计的全表扫（低中）
- `turn-engine.ts:1119-1122` `ledgerOf = events.list().filter(turn)`；`committer.ts:56-124` `describePrompt` 读全量 records/events.list(tagUsage)/relationships.list(labelUsage) 后只取最近几条。

---

## C. 规模（state / 召回 / 记录）

### C1. recall 的 O(全史) + N+1（✅ 证据行为子代理所读）
- `packages/dsh-roleplay-state/src/memory/recall.ts:280-332` `gather`：`events.perceivedBy(characterId)` 无 turn 过滤；`clock.log()` 每次全表读 `time_log`（只增不删：`sqlite/clock-repository.ts:44-54`）；`memories.list(characterId)` 全量。
- `sqlite/event-repository.ts:165-179` `perceivedBy` 逐行 `this.get(row.e_id)`；`toEvent` `:218-226` 再各查 involves/items 两条；`:97` `events.list` 同样逐行。
- 调用：每个角色每回合一次 `recaller.recall`（`character-attempt.ts:36-53`）；`recallPreview` 与随后真实回合对同一 situation 各算一遍（`turn-engine.ts:691-714`）。
- 建议：一条 JOIN 出 perception+event+involves/items；`gather` 加 sinceTurn 窗口/候选预排；time_log 增量或 GROUP BY。

### C2. `read_records` 无 scope 下推（✅）
- `packages/dsh-roleplay-state/src/records/read.ts:110-111`（rounds 仅内存过滤）、`:131-135`（events 全量 + 每事件 `perceptionsOf`）、`:136-139`（beliefs 每角色 list + 每 belief `evidenceOf`）、`:145`（再全量 events.list + hiddenFrom）、`:148-184`（每 item describeHolder→holding；每 relationship `relations.history`；knowledge 每行 `locations.allExits()` 一次全表 + subject 查询）；`:186` 才按 `only` 裁剪。
- 结果：`only:['claims']` 先把整库读一遍；`keyOf`/`factionKey` 线性 `find`（`:97-99`）。
- 建议：把 only/rounds/relationshipsSince 下推 SQL；按 section 惰性构建；JSON 聚合一次取全；`keyOf` 改 Map。

### C3. 词表/向量计数全表聚合（✅ 证据行）
- `packages/dsh-roleplay-state/src/sqlite/recall-index.ts:84-93`（`informative()` 每词条 `COUNT(*)` + vocab IN）、`:95-96`、`:113-118`（`info()` 每次 `SUM(embedded)` 全表扫）；`store.ts:255-261` `storedEvidence` 每次重算 lexical+dense；每个角色各一次。
- 建议：用 metadata 维护计数；同 situation 的 evidence 缓存；vector() 只读 metadata。

### C4. 动态 SQL 预处理语句缓存无上限；写事务强制同步
- `packages/dsh-roleplay-state/src/driver/node-sqlite.ts:5,53-56`（`statements` Map 无淘汰）、动态 `IN (${...})`（recall-index.ts:69,89,104 等）；`:27-36` 事务回调返回 Promise 即抛。
- 建议：LRU/finalize；IN 用固定占位或临时表。

---

## D. 子代理 / 提示词 / 预算

### D1. 工具原始返回值无体积上限（高）
- `src/host/agents/child.ts:386-412`：`cut` 只截 trace 的 note（:390），`:410-412` 直接返回 `outcome`；角色工具与 external 工具都经此。大返回整段进下一轮上下文。
- 建议：统一包装层限长 + 分页/引用提示。

### D2. 中文 chronicler 的"words/字"单位混用（高）
- `src/host/compaction/chronicler.ts:21-25` 在本地化 task 后统一追加英文 `Write at most ${words} words.`；`prompts/zh/roleplay/chronicle-digest.md:1` / `challenge-chapter.md:1` 说的是"大约 N 个字"。
- 建议：长度指令放回各语言提示词或用本地化片段。

### D3. `fitted` 40 单位下限（中高）
- `src/host/compaction/chronicle.ts:25-26,94-95,120-121,139-140`：`Math.max(40, Math.min(budget, ...))`，与注释"不要求超过素材支撑"相悖；极短素材被要求写 40 单位 → 诱导填充。

### D4. 摘要单条超预算后可永久超限（中高）
- `chronicle.ts:127-144`：折叠循环只在 `chapters.length > 1` 时合并，无对模型返回文本的硬校验；单条过大 chapter 永远留在 composeSummary。

### D5. 提示词文件缺失静默回退英文（中）
- `src/host/prompts/library.ts:61-66,99-101,135-140`：第一份存在的文件即返回，缺 zh 时无报错/诊断 → 中英混发。

### D6. 语言扩展的硬编码（中，结构性）
- `src/host/agents/budget.ts:1-4`（仅 zh 前缀用 1.5 token/字）、`orchestration/protocol.ts:95-100`（answerLimits 只认 zh）；新 CJK 语言的 token 低估、字数限制落回英文默认。

### D7. 每次 helper 新建 + 销毁完整 DSH 子代理（中，结构性）
- `child.ts:447-448,526-536,547-556`：每次 randomUUID 新 childId + `subagents.startActivation` + dispose/删 session。
- 建议先量化再考虑复用（风险：上下文/工具/session 隔离）。

---

## E. 集成面（客户端 / HTTP / 同步 / 自动）

### E1. 16KB JSON 上限 vs 15KB 提示词（✅）
- `src/host/http/body.ts:4-5,15`（MAX_BODY_BYTES=16*1024，直接 413）；`host/http/routes/worldFiles.ts` 所有世界编辑/`PUT /worlds/prompts/item` 都走它。实测 `prompts/en/roleplay/game-master.md` 15,090 B、zh 15,004 B、record-keeper 13,117 B。保存提示词必 413，错误信息无定位。
- 建议：按路由设上限（整文档/提示词更大），错误带上限与实际大小；补回归测试。

### E2. 时间线 view 每次读盘 + TurnsDock 2s 无 pageVisible（中高）
- `timeline/service.ts:73-80` `view()` 每次 `readTimeline`（readFileSync+JSON.parse）；`client/transcript/TurnsDock.tsx:64` `setInterval(look, 2000)` 无 pageVisible；`:68-72` marks 变就 GET 整个时间线。
- 建议：mtime 缓存/ETag/`?since`；轮询加 pageVisible 与 onPageVisible。

### E3. 自主 ticker 每 30s 给所有会话打开 SQLite（高）
- `src/index.ts:188,194-204`（autonomyTickSeconds 默认 30，=0 仍按 60s 醒）；`host/autonomy/ticker.ts:28-39` 先 `sessions()` 拿全部再判 settings；`host/sessions/list-sessions.ts:16,34`；`state/src/sessions.ts:94-102` 对每个没在内存中的会话 open→metadata→close。
- 建议：先轻量列目录+settings 判断再打开；缓存列表；seconds===0 直接 return。

### E4. 同步 status 每次全树指纹 + 冲突扫，2s 一次；untilIdle 不看 pageVisible（中高）
- `host/sync/service.ts:93-128`、`host/sync/units.ts:42-53,56-66`（readdir+stat+sha256）、`client/pages/sync/sync-controller.ts:60,79-89`。
- 建议：缓存指纹/轻量视图；一次遍历同时算；pageVisible。

### E5. sync `pull()` 非原子镜像（中高）
- `sync/service.ts:488-498,449-452,455-476`：`rclone sync` 直接写活动目录；中途失败 → 指纹不匹配 → `diverged:'both'`。
- 建议：临时目录 + 校验 + rename；失败保留旧目录。

### E6. 导入上传整块进内存 100MB×4（中高）
- `host/http/body.ts:29-40` Buffer.concat；`host/config.ts:96-97` 默认 100MB、并发 4。
- 建议：流式落盘；加在途总量限。

### E7. settings 无界 Map、以及我上轮改动的一个契约提示
- `host/sessions/settings.ts:8,69-84`：`known` Map 只增不删（删除会话/换根不清）；建议 LRU。
- `src/host/orchestration/concurrency.ts:28`：`(provider as { gate?: unknown }).gate` 读的是未公开字段（`@dsh-ai-providers/core` 类型里没有）；`:74-86` `roomForBackground` 只查 active<max 与 queued.foreground===0，**忽略 queued.background**，且是一次快照（TOCTOU）。建议：纳入 queued.background（`active+queued.background<max`），并登记进 dsh-api-contract 或加契约测试。

---

## 已核查、未发现问题的部分（本轮读过）
- SQLite 事务语义：同步 API + BEGIN IMMEDIATE + 嵌套 SAVEPOINT；无 await 留在事务内。（`driver/node-sqlite.ts:27-36`）
- 索引覆盖：relationships/faction_relationships/events/perceptions/recall_items 均有可用索引（`sqlite/schema.ts:146-161,489-506,180-189`）。
- `completeCommits` 封存顺序；封存后事件不可改；reflection 的 ceiling 等未封存 perception。
- `deliver` 在 keeper 在飞时先 `flush` 再 `afterTurn.start`（默认并发下不冲突）。
- 删除会话顺序（halt→cancel→whenIdle→flush→detach→删目录→api-session/removed）谨慎；HTTP 鉴权与同步锁闭合；ticker timer ctx.effect 清理；timeline 文件 rename 原子。
- `deliver` 的 `suggestAfter`（现为 wantSuggestions 延迟）与 `stateFor` 语义一致。
- 提示词字段顺序、结构化输出、beforeSubmit、重复调用守卫在正常路径工作。
- 中英提示词同名同变量齐（除本报告 D2 的单位句）。
- 上一轮 P1–P5 的改动本身：并发组判断（见 E7）、suggestions 延迟、judge preview 合并、timeline 并发等已由本轮重新读码。

## 建议的推进顺序 (性价比)
1. **A1**（一行）、**E1**（一处上限/路由）、**A2**（serial 收尾）、**A3**（串行队列）——都是小改，消正确性雷。
2. **A4**（after-turn 丢工作）、**B3**（backgroundCheck+二次提交）、**B4**（settle）——失败率/速度。
3. **B1**（快照移出主线程）、**A5/B2**（keeper 整库比较）、**E3**（ticker）——最显眼的固定浪费。
4. **C1/C2/C3**（recall/records 下推 SQL）——"大故事/多结构"的承载能力。
5. 其余按需。

*注：本报告全部为静态读码结论；未为主观建议跑基准。复现性/数值请以实际测试为准。*
