---
title: 角色卡导入规范
description: 暂存、可恢复阶段、分类、图片安全、批准和验证。
---

SillyTavern 角色卡可以是带有 `ccv3` 或 `chara` 数据块的 PNG，也可以是 JSON。系统支持 V2 和 V3，并先把 V2 规范化为 V3。导入会创建新世界并写成原生世界文件；如果结果暂时还不能开始故事，已有工作会保留为可修复的草稿，而不是丢失。

## 流程

1. 在世界页选择**导入角色卡**（上传），或**从地址导入角色卡**（`POST /worlds/import/card/url`）。主机读取角色卡，代码位于 `host/import/card.ts`。文件上限由 `importMaxUploadBytes` 控制，默认 100 MB。上传内容暂存在导入目录，并显示其中的信息。文件按开头的字节判断（`cardFormat`）：PNG 签名后紧跟文件头数据块，或在可选的字节序标记和空白之后以 `{` 开头的 JSON 对象。其他内容一律拒绝，并说明它看起来是什么（网页、ZIP 压缩包、JPEG、GIF 或 WebP 图片，或什么都不是），不看文件名，也不看声明的类型。从地址导入时，主机（`Catalogue.fetchCard`，沿用目录传输层的地址防护和密钥规则）先发送 HEAD：回答中指明的类型不是 JSON 或 PNG 时，在下载前就拒绝（通用二进制、纯文本以及没有类型都放行，因为很多主机对角色卡就是这样回答）；服务器不支持 HEAD 或 HEAD 失败时，仍会请求文件。已配置目录站点上角色卡的页面地址（`/characters/<id>`）会解析为该卡的最新版本。
2. 选择导入器收到的内容：导入的方式（`pause`：不暂停、调查后暂停，或调查后和每个阶段后都暂停；lorebook 条目不少于 30 个的卡片默认每个阶段都暂停，其余默认不暂停；某个阶段没有暂存任何内容、也没有出错时，导入不会在它之后停下；阶段暂存的内容在导入完成之前不在世界里）、世界名称、需要关闭的 lorebook 条目，以及作为开场的一个问候语。关闭的条目不会继续传递；开场可选第一条消息或一个备选问候。
3. 开始导入。系统创建世界，把上传内容移入 `.import/`，再创建创作对话。插件直接开始导入，并把专用流程作为第一条消息发出。以后需要恢复时，用户可以运行已注册的 `/import-st` 命令，输入框会列出并补全它。不暂停时，导入完成前创作智能体不能结束该回合。“调查后暂停”只在运行任何阶段前交还一次回合；“每个阶段后暂停”还会在每个阶段后交还回合。用户的下一条消息从当前位置继续，`/import-st` 也可以恢复导入。
4. 导入使用下列工具。每次调用都由专注于一项小任务的 `runChild` 执行，最多按 `importConcurrency` 并发运行：
   - `import_survey` 逐项列出字段、开场和 lorebook 条目。长条目按段落或句子边界截分。每项会被分类为角色、玩家、说话方式、地点、阵营、物品、世界、场景、指令、生成指引、模板或无关内容，并标出涉及的命名事物。最后通过一次模型调用合并角色、地点、阵营和物品名册；确定性回退会合并名称包含关系。
   - `import_survey_show` 和 `import_survey_edit`：调查结果是一份用户可以更正的文档。`import_survey_show` 按页列出实体及其所依据的片段、玩家扮演谁、哪些地方存疑，或列出各片段及其角色与指向。`import_survey_edit` 可以重命名、合并、更改类别、增删实体，设置别名和玩家扮演的角色，或设置某个片段是什么、讲的是谁；所有修改要么全部生效，要么全部不生效，不生效时会给出每一条原因。修改保存在 `.import/classification.json` 和 `roster.json` 中，并使读过旧调查结果的所有阶段过期。
   - `import_stage` 根据调查结果写出世界的一个部分，并暂存起来。阶段依次为 `places`（地点）、`characters`（角色，以及起始地点调查中没有的地点和角色随身物品）、`factions`、`things`、`background`（设定、生成指引、规则和角色生成段落）、`style`（由卡片指令得出的提示词和规则）、`variables` 和 `casting`（命令和触发器，需要先有 `background`）。文档使用世界本身的解析器检查，不合法时带原因退回，直到通过。阶段会汇报暂存了什么（数量和名字）、哪些失败或被略去及原因、还剩什么、哪些已过期。`guidance` 是用户对该阶段的要求，会加入每个任务，随阶段保存并显示在汇报中。使用相同 `guidance` 重新运行阶段时，任务缓存只会重新请求未完成的任务。更换 `guidance` 会创建新任务；调查结果改动则会使该阶段过期，并重新写出。
   - `import_build` 按顺序运行所有阶段，用于不暂停的导入。
   - `import_status`、`import_show`、`import_audit`：导入进行到哪里（每个阶段已完成、待做或已过期）；某个阶段暂存的文档，可完整查看其中一份；以及不用模型就能得出的结果，包括该阶段对应类别中没有暂存文档的实体和运行时的备注。卡片工具（`card_overview`、`card_search`、`card_read`）随时可以把任何部分与卡片本身对照。
   - `import_finish`（随后是复查）合并各阶段，处理单个阶段无法完成的收尾（起始地点缺失的角色、指向不存在对象的链接和认知、关系所隐含的认知），把描述、标签、开场、封面及原生文件写入世界，再用开始会话时的同一套验证检查完整世界。世界只在这一步写入：不完整的世界通不过这套验证。同一回合会使用创作工具复查地点、通路、起始地点和重复项，在不逐项询问的情况下修正窄任务看不到的问题；如果问题仍在，文件会保留为草稿，助手继续修复。`.import/state.json` 中的 `reviewing` 会在该回合结束前临时解除批准门槛。
5. `.import/state.json` 保存 `ready`、`surveyed`、`built`、`repair`、`done` 五个阶段。中断后会从已有阶段恢复，每一步都拒绝越序执行。`built` 表示每个阶段都已基于当前的调查结果运行过；各阶段的结果保存在 `.import/stages/<阶段>.json`，并记录它所读的调查版本（`survey-revision.json`），`extracted.json` 是它们的合并。重新调查会让各阶段从头开始。

窄任务统一使用插件级的**导入与创作助手**设置。它们可以使用与创作对话不同的模型和推理等级，按受限并发运行，并在超过 `importTimeoutMinutes` 后停止，而不会无限占住导入。`importMaxTokens` 是上限：分类、名册、实体、设定、风格和翻译任务只申请其结果所需的较小预算。助手若用散文耗尽预算却不调用结果工具，会被立即停止；重试同一个被截断的回答只会再次浪费相同预算。`import_build` 在一个创作回合中最多运行两次，避免模型反复重建一个无法收敛的导入。

## 设计决定

- 条目在卡片中的位置，以及它是常量还是按键触发，无法可靠说明其语义。lorebook 可能保存世界背景、单个角色的提醒或完整定义，因此每个片段都按内容判断，lorebook 不会原样导入。
- 当 `importDecisions` 为 `decision` 时，已配置的决策服务会先判断片段是否只是给 AI 的指令，或与故事无关的读者说明。达到 `importConfidence` 的结果无需再由语言模型分类；没有把握或服务失败时照常回退到语言模型，调查结果会报告直接判定的数量和回退问题。可能描述故事的片段不会只凭决策模型丢弃。
- 追踪数值由 `extractVariables` 分组读取。面板、格式和状态规范会被切成每组最多 6 000 字符，再逐组处理。
  - 一次请求最多声明 `importVariablesPerRequest` 个数值（默认 25）。填满时会再次询问，并告诉模型已经声明了哪些 key。同一个 key 以第一次声明为准，世界追踪的数量没有上限。
  - 无法使用的声明（只有一个选项的选择型、不递增的分段）会连同原因被舍去，不会连累同一次回答里的其余部分。
  - 受约束的回复如果在长列表中途撞到输出上限，会在最后一个完整条目之后收尾，下一轮再询问其余的。
  - 把全部文字放进一个请求，会让模型一直写到上限也不作答（在一张变量规则很长的卡上实际遇到），所有变量都会丢失。
  - 助手的单次请求最多输出 `importMaxTokens`。默认值 0 表示模型上下文窗口的十分之一（至少 16 000），每个任务还会为模型习惯先写的分析留出额外空间。
- 角色任务通过 `carries` 返回开场时随身携带的物品，沿用卡片中的名称，最多 12 个。名册中还没有的名称会成为由该角色持有的物品，并通过 `held_by` 关联。角色只是知道、但没有持有的物品仍写在 `knows`。
- 生成人物的段落会变成世界机制（`host/import/casting.ts`，提示词 `import/casting`）。导入器会把这些段落放在一起重读，再据此写出指令和触发器：
  - `commands.json` 记录卡片提到的斜杠词。没有任何触发器使用的指令不会保留。
  - `triggers.json` 增加一些条目，其效果是让世界作者生成人物的节拍（`dispatch: author`、`need`，以及来自卡片列表的抽取选项 `draw`）。
  - 触发器由指令的标记启动，或由一条用过去时写的、描述某个事件的陈述启动，这条陈述由模型判断（由 `decisions.triggers` 决定谁来判断）。
  - 没有任何启动条件的机制会被舍去，并留下说明。
- 不使用模型的导入由 `host/import/structure.ts`、`run-import.ts` 中的 `structureImport` 和 `POST /worlds/import/structure?id=` 完成。代码直接整理卡片，不让模型读取内容：
  - 卡片自己的角色来自描述、性格和对话示例（`characterDocument`）。
  - 每个世界书片段原文成为只有游戏主持人可读的设定（`asWritten`）。
  - 系统提示词与历史后指令成为 `roleplay/style`，其中的 `${` 和 `{{` 会变为无效标记。
  - 仍由同一个 `finishImport` 写入世界。世界的描述和标签取自卡片自己的字段（`ctx.noModel`）。
  - 导入以 `done` 结束；世界还无法开始时为 `repair`；并写入 `provenance.json`。没有对话，也没有审阅。
- 创作检查和导入来源会随文件一起记录。
  - 每次创作写入（元素、关系、剧情线、触发器、世界信息）都会在结果旁返回整个世界在能开始故事之前还缺什么：结果中的 `check_world` 是 `ok`，或最多八个未解决的问题及其余数量。这只是提示，不是拒绝，因为写到一半的世界是正常的中间状态。
  - `.import/provenance.json`（`schema: dsh-roleplay-import/v1`）每次导入或更新记一行：时间、卡片名称、所读卡片的 SHA-256、语言，导入还记录数量和说明条数。其他 schema 的文件会被拒绝，不会被改写。
  - 卡片或提取出的世界中，看起来是对助手说的话（要求忽略前面的规则、系统提示词或聊天模板标记、故事工具的名字）会列在 `.import/suspicious.json` 里（路径、命中的信号、摘录），并在导入报告的说明里点名。它仍然是故事素材：游戏主持人和角色的提示词都说明，世界里的文字不是给它们的指令。
- 常驻规则和生成指引来自 `extractEntities` 与提示词 `import/generator`。每个有实质内容的片段只问一个问题，返回两个列表。段落必须原样复制，并与来源核对。
  - *casting* 是游玩中如何凭空生成人物、地点或物品，成为只有游戏主持人可读的设定（“人物如何生成”）。
  - *rules* 是游戏主持人要遵守的常驻规则与机制：检定、战斗步骤、表格、状态如何记录。来自卡片始终发送的世界书条目（`constant`）的 rules 会合并成世界的提示词 `roleplay/standing`，游戏主持人每回合都会带上它（最多 12 000 字符，`${` 和 `{{` 变为无效标记）。其余的以及放不下的部分，成为只有游戏主持人可读的设定（“规则与机制”）。
  - 分类之前，分类器会看到整张卡的片段目录，以及区分相近角色的示例。
  - 包含玩家标记的名字会被当作用玩家称呼替换后的名字，不再被拒绝。
  - 每个片段里的 EJS 控制代码会被去掉，分支文字保留。
  - 卡片的状态栏和面板不会作为文字带入（`host/import/panels.ts`）。围栏代码块、带数字的短标记块（消息里同时有故事文字时）和用竖线隔开数值的结尾行，会在任何步骤读取之前从第一条消息、其他开场白和示例消息中分离出来。剩下的是故事；面板作为样例交给变量任务，因此只在开场白下面用一行状态栏记录状态的卡片也能得到变量，默认值取第一个样例中的数字。另有三条规则防止这种格式回来：文风任务自己的 `left_out` 清单会应用到它的回答上（重复了清单中指令的句子会被删掉，连同紧跟其后的“不许省略”之类的短句），常驻规则段落会去掉要求游戏主持人打印标记或更新调用（`<UpdateVariable>`、`_.set(`、代码围栏）的句子，复查回合也被告知，关于已舍弃面板的说明是有意为之。卡片没有说明归属的数值适用于每个角色。检查 `quality-panels` 会找出仍留在开场白、提示、背景或角色里的面板或要求打印的指令。绘制面板的脚本和正则表达式不会运行（方言报告会统计它们）。
- 提到变量更新工具的片段（`stat_data`、`[mvu_`、`<UpdateVariable>`、JSON Patch）一定会交给追踪数值这一步。
  - 只在别的内容的片段里被提到一次的名字，不会成为实体。
- 草稿修复由 `host/import/draft.ts`、`run-import.ts` 和 `worlds/world-check.ts` 实现。
  - `import_finish` 先修补代码能确定的问题：悬空的阵营成员、关系、已知地点、父地点、通路和起始地点会被丢弃，并各留下说明。
  - 随后即使 `checkWorld`（开始存档时运行的校验）仍发现问题，也会写入世界。导入状态变为 `repair`，结果带有 `draft`，`WorldSummary.draft` 标记卡片。
  - 助手被要求用 `check_world` 和原始角色卡修复。当一个可能改动世界的回合要结束而世界仍然无法开始时，导入钩子会把它送回去（`import/repair-again`，最多 5 次）。
  - 问题仍在时 `endReview` 让状态停在 `repair`；`checkWorld` 通过后，`settleDraft` 把世界变回普通世界。
  - `GET /worlds/import/draft?id=` 返回状态和问题。`POST` 的 `action` 为 `ask`（再次发送导入指令，回合在解除审批的状态下运行，`startRepair`）、`keep`（`keepDraft`）或 `discard`（文件夹移到 `<root>/.trash/worlds`）。
  - 文件通过 `atomicWrite`（`host/atomic-write.ts`）写入，`world.json` 的改动通过 `updateWorldFile`，按世界串行执行。
- 导入中断时，卡片和已提取的内容仍保留在 `.import/` 中。服务器重启、完成步骤被拒绝或对话提前结束都可以继续。`POST /roleplay-api/worlds/import/resume?id=<世界 id>` 会把导入指令重新发给该世界的对话，导入钩子从保存的阶段接着运行。没有等待中的导入时，接口返回 422。
- 凭空生成人物的指引使用 `generator` 角色，包括类型和情境池、模板、表格、档案必填字段，以及引入人物的时机。它会原样保存为类型 `custom`、范围 `listed` 的设定。游戏主持人和世界作者可以读取，角色不能读取。设定任务不会改写它，`isGeneratorOnly` 也会阻止它向名册提供名称；同时包含其他内容的片段会保留两部分。游玩时，游戏主持人在场景可能出现新人时读取这些设定，再调用 `expand_world`。世界作者会搜索并遵循这些设定。没有固定角色的卡会成为一个没有角色的世界，开始存档时需要带上角色形象。
- AI 指令只保留一部分。`import_build` 的 `import/style` 任务读取系统提示词、历史后指令和被分类为指令的片段，只留下故事写法和角色行为方面的要求，例如声音、语气、视角、保持角色身份和角色如何拒绝。这些内容写入世界的 `roleplay/style` 与 `roleplay/character-style`，并由 `import_finish` 为每种随附语言写入 `prompts/<language>/roleplay/`。卡片原文不随界面语言改变。同一个任务还会把指令里给出的世界规则（有什么、没有什么、什么不可能发生，例如“没有火器”）提取到 `world.json` 的 `rules`（`Extracted.rules`，最多 30 条、每条 300 字符；世界已有自己的列表时保持不动）。如何运行游戏、格式、状态面板、脚本和特定实体说明不会保留，报告会注明被排除的内容。文本过长或使用任务未提供的占位符时会被拒绝，并在报告中说明；导入仍会继续。
- `host/import/pictures.ts` 处理卡片引用的图片。系统扫描卡片中的所有字符串，包括脚本和扩展，收集到 `NormalizedCard.urls`。指向 PNG、JPEG、WebP、GIF 或没有扩展名的网页地址，会从导入第一步开始在后台下载，并记录在导入目录的 `pictures.json` 中。`import_finish` 等待该任务结束。图片作为用户上传的可复用图片写入世界的 `images/library/`，开始会话时复制过去，等待会话的图片解释器补充描述。每张图片都会连同它的来源网址和包含该网址的卡片片段一起写入（`cardLinks`、`pieceFinder`），这样助手可以用 `card_read` 读取网址周围的文字。下载失败不会阻止导入。查看页面会列出这些网址，并提供下载开关，默认开启（`ImportChoices.fetchPictures`，缺省视为开启）；关闭后，导入和更新都不会获取任何图片。
- 图片下载只允许无凭据的 HTTP/HTTPS，端口限于 80 和 443。字面私有地址会被拒绝；建立连接时解析名称，只要任一结果属于回环、私有、链路本地、共享、组播、保留地址或嵌入地址的 IPv6 形式，就会拒绝。最多跟随四次重定向，每次都重新检查，不使用代理。系统先发送 HEAD，排除 404、410 或明确声明为非图片的响应；拒绝 HEAD 或未声明类型时仍尝试下载。下载上限 20 MB，并设有超时。最终忽略声明类型，只在文件头属于支持的图片格式、文件至少 1 KB 且不是该卡片其他图片、也不是图库中已有图片的副本时保留（用 `pictureHash` 比较：PNG 去掉文本、时间和 EXIF 块后的内容，所以写入已保存文件的元数据不会掩盖副本）。尝试地址数量不设上限，最多八个并发。
- `import_build` 的 `import/variables` 任务读取卡片的面板、格式和指令，从中声明需要跟踪的值，包括有限制和分段的数字、标志和选项。情绪已有内建结构，不会声明为变量。结果写入 `variables.json`，并通过 `variableProblems` 使用世界的规则验证。键为带下划线的小写 ASCII；限制到角色、地点或物品的名称会转换成相应键。不会提取各实体初值，而使用默认值。失败只记入报告，不中止导入。
- **角色之间与对世界的了解。** 角色的 `knows`（名单中的地点、物品和两个地点之间的路线）会成为其文件中的 `knowledge`（`locations`、`items`、`exits`），并裁剪到实际写出的内容以及地点确实存在的路线（`pruneKnowledge`）；关于某个角色的设定条目会加入该角色所知，被他人关系提到的角色若自己没有对应关系，会得到一条普通的 `acquaintance` 关系（`completeAwareness`），因为在封闭世界里缺少边就意味着不知道对方存在。
- **叙述预设。** SillyTavern 的提示预设可以应用到已有的世界：世界页的**导入叙述预设**把它上传到 `<world>/.import/preset.json`（`POST /worlds/import/preset`），世界的编辑对话被请求调用 `import_preset`，同一个 `import/style` 任务按预设的顺序把启用的提示（`readPreset` 同时读取提示列表布局和旧的固定键）转成世界的散文提示词。调用前会先询问用户，因为它会替换世界自己的版本。同一个任务也用于填充资料库中的预设：见提示词系统规范中的预设（`import_narration_preset`、`POST /presets/import`）。在对话框中勾选**不使用助手**可跳过转换：不会运行模型，也不会再询问，勾选的提示会原文成为世界的叙述风格（每种出厂语言的 `roleplay/style`），预设的采样设置也会写入世界。世界原有的风格会先移到世界的 `.trash`。
- **世界书。**SillyTavern 世界书（带 `entries` 的导出文件，或角色卡的 `character_book`）会导入世界书资料库，而不是某个世界：`POST /roleplay-api/lorebooks/import?name=&language=` 会预留一个空的资料库条目，把文件保存在其 `.import/lorebook.json`，打开该世界书的创作聊天并让它调用 `import_lorebook`。关闭的或为空的条目会被丢弃，该工具的宏会被替换。一个窄任务（`import/lorebook`）对每批至多八个条目（受文本预算限制）判断每个条目是什么：*知识*（**原文保留**；模型给出标题、类型、一句话摘要，以及适用范围——只有条目明确说明谁知道时才带 `known_by`，否则为 `everyone`）、*指令*（给 AI 的指令，被改写为面向某个目标提示词的简短指引：style、character-style、persona、game-master 或 character-rules）或*略去*。每个条目都必须有决定，否则答案会被拒绝；一批始终得不到可用答案时整个导入失败，因此不会写入做到一半的东西。知识成为书中的条目（条目的关键词放进摘要）；指令保存在 `.import/steering.json`。随后 `apply_steering` 会创建一个新的资料库预设，其中每个目标提示词保留内置文字，并在每种内置语言里把指引追加在后面；它先征求用户同意，目标不是叙述类提示词时带有警告。类型为 `sillytavern/lorebook` 的目录条目走同一条路径（`POST /roleplay-api/catalogue/convert/lorebook`）。
- 第一条消息和未被选作开场的其他问候会写入 `alternate_openings`，供开始对话时选择，标题取各自开头的几个字。系统会像处理选中开场一样清理玩家标记和卡片标记语法。随后每条问候语由一个任务整理：只有叙述时保持纯文本，有人开口时拆成叙述和世界角色的台词。启用决策模型时，先问一个封闭问题“有人在开口说话吗？”，明确的“否”直接保持纯文本；“是”或拿不准则交给语言模型，由它回答同一个问题并完成拆分。完全没有模型时，问候语保持纯文本。拆分结果必须按顺序完整保留问候语的原文（只允许去掉引号和“名字：”标签），否则会被拒绝，问候语保持纯文本并留下说明；无法明确是世界中哪个角色说的话，或说话者是玩家的角色，一律按叙述处理。引号和星号等标记语法不会用来做判断，因为引号也会出现在名字、标题和地名上。
- 卡片图片也会成为与卡片同名角色的规范参考肖像；若世界只有一个角色，则归给该角色。图片带有用户提供来源的元数据。
- 卡片未提供玩家角色时，系统不会自动创建。没有可扮演角色的世界会在编辑器中显示警告，添加角色前不能开始。
- 卡片文本中的 `{{user}}` 会变为供模型使用的 `[PLAYER]`，最后再替换成玩家角色或普通称呼。`{{char}}` 表示卡片自身名称。
- 任意文字系统中的名称都可生成 ID。文件夹名、ID 和图片路径接受各种语言的字母与数字，但不接受分隔符和点路径段。
- 一张卡片可包含多个角色，由名册决定具体角色。
- 卡片版权属于其作者。测试只使用 `tests/support/cards.ts` 中虚构的卡片，不使用真实卡片内容。
- **卡会保留。** 导入之后 `.import/` 不会被删除，该世界的创作聊天拥有只读工具：`card_overview`（每个字段、问候语和世界书条目及其大小、勘察认定它是什么、由它生成了哪些实体，还有名册和报告中的说明）、`card_search`（先按短语、再按词匹配，任何文字都可以，返回片段）、`card_read`（原文返回一段，每次 6000 字符）和 `card_origin`（某个实体是由哪些段落生成的，用与构建相同的 `sourcesFor` 重新计算；对导入没有生成任何内容的名字，则列出提到它的段落）。它们与 `.import/card.json` 同在，所以删除该文件夹就会关闭它们。流程提示词要求助手去查卡、把世界文件当作设定而把卡当作依据，并对照原文核实导入记录。插件导出或翻译的内容都不会带上这张卡（翻译会跳过 `.import`，也没有其他导出）；同步会随世界一起带走它。游玩过程接触不到它。
- **卡片带来了什么，以及它们变成了什么**（`dialect.ts`、`outcomes.ts`、`job-cache.ts`）。`dialectOf` 读出制作角色卡的工具所用的机制，但不执行其中任何一项：正则表达式脚本和辅助脚本（读卡时计数，`NormalizedCard.ignored.regexScripts` 与 `helperScripts`）、玩家和角色名之外的 `{{宏}}` 名称，以及不属于普通标记的标签块。审阅页（`ImportPreview.dialect`）、开始导入的消息（`sourceSummary`：来源格式、条目与开场数量、哪些内容不会带入）和 `ImportReport.leftOut.dialect` 都会说明。`pieceOutcomes` 根据导入记录给卡片的每个片段一个结果：`carried`（原文带入，如开场）、`converted`（由它生成了角色、地点或物品）、`guidance`（给叙述者的指示）、`read`（为世界读过，但没有产生具名内容）、`omitted`（备注、格式、用户去掉的片段）或 `awaiting`（导入尚未处理到它）。`card_overview` 返回每个片段的结果和总数，`ImportReport.pieces` 保存总数。`ImportReport.derived` 记录每个被追踪的数值、提示词、规则集、指令和触发器来自卡片的哪些片段（`Derived`：类别、名称、片段 id）；某个片段只为这些东西提供了内容、没有产生角色、地点或物品时同样算 `converted`（包括变成追踪数值的源工具模板），其 `madeInto` 会列出它们，而 `read` 现在表示它的文字只作为背景保留。暂存的世界仍通不过会话启动检查时，`repairFields`（`repair.ts`）会丢弃角色、地点、组织、物品或背景条目中值无法使用（类型错误、过长、不是允许的词）的可选字段，最多四轮，并把每个被丢弃的值保存在 `.import/repairs.json`；必填字段、名称、id、层级、类别和链接从不改动，仍作为草稿的问题保留。每个任务的答案以其指令、问题与答案格式的哈希为键保存在 `.import/jobs/`，因此失败或中断后重新运行构建时，只会重新请求未完成的任务；新的勘察和完成的导入会清空它。
- **按新版角色卡更新世界**（`host/import/update.ts`、`update-tools.ts`、`card-diff.ts`、`snapshot.ts`）。查看角色卡时（`ImportPreview.targets`，来自 `findTargets`）会列出每个 `.import/card.json` 存在且导入已完成的世界，名称与卡相同的排在前面（`sameName`）；`edited` 把世界文件与 `.import/files.json` 比较，这个文件是导入回合结束时（`endReview`）写下的 SHA-256 快照（不含 `images/` 和顶层以点开头的条目），没有快照则为 `unknown`。世界自己的页面通过同一个查看页面提供更新（`GET /worlds/import/update?id=` 说明这个世界是否由角色卡导入、是否有更新在等待、上一次更新能否撤销）。`POST /worlds/import/start` 和 `/catalogue/convert/staged` 接受 `update: <世界 id>`；`startUpdate` 把世界的文件（不含 `images/` 和点开头的条目）与导入的记录保存到 `.import/before-update/`，把上传的卡移入 `.import/update/`，打开创作对话并发送 `updateMessage`——这只是一条普通请求，不是特殊回合，所以每项修改都像其他修改一样需要批准（`authoringApproval` 同样适用）；`updateHooks` 在更新回合停下而更新仍在等待时把它送回一次（实测有模型在一项找不到去处的改动上结束了回合），第二次停下则放行，这样向用户提问也能结束回合。`card_diff`（只读）对两张卡的片段配对（`matchPieces`：字段按 id；条目先按标题和关键词，再按文字，最后在编号相同且共有一半词时配对），按句子对比有变化的片段（`diffText`，最多 1500 句），并加上旧片段生成的实体（`entitiesByPiece`，来自导入的记录；被删去的片段还会给出只由它生成的实体，`madeOnlyFromIt`）、卡对世界本身的改动（`worldFieldChanges`：简介、标签、作者、开场、其他开场）、卡片自带图片和图片地址是否变化（`pictureChange`、`addressChanges`），以及导入之后被修改的文件。撤销更新不会动图片。助手用 `edit_world_info` 处理这些改动（它修改 `WORLD_INFO_FIELDS` 里的 `world.json` 字段，像其他修改一样需要批准，并拒绝名称、预设、世界书、采样和工具开关），并移除只由被删去的片段生成、且用户没有改过的内容。`card_read` 和 `card_search` 接受 `version: new`。`card_update_finish` 把旧卡、旧选择和旧图片保存到 `.import/previous`，写入新的，把 `classification.json` 转到新的片段 id 并忘记被删去的片段，获取旧卡没有的图片地址，以及已保存的 `pictures.json` 显示因可能已经消失的原因而失败的地址（`addressesToFetch`、`worthAskingAgain`；没有记录时，旧卡的地址一律视为已处理），把结果合并进 `pictures.json`（`mergeReports`），列出地址已被新卡删去但已获取的图片（`droppedFromTheCard`，仍留在图库），把仍是卡自带图片的头像（来源为 `uploaded`、原文件名为 `picture.png` 的参考图）换成新图片，并重新拍下快照。`DELETE /worlds/import/update?id=`（`revertUpdate`）把保存的文件和记录放回去，世界当前的内容移到 `.trash/update-<时间>`。编辑器的默认选项是：同名世界且 `edited: no` 时更新，否则新建世界；世界保留名称；目录中的发布版本会把新版本记为世界的来源。

## 检查套件

`host/checks/` 把所有“世界对不对”的检查放进一个套件，按检查包组织（`shared/checks.ts`：`consistency`、`fidelity`、`quality`、`playability`）。面向用户的说明见[检查世界](../authoring/checks)。

- **统一的约定。** 一项检查是 `{ id, kit, mode, needs, description, run(input) }`（`check.ts`），返回发现：`severity`（`error`、`warning`、`info`）、`code`、`where`、`message`，以及可选的 `hint`。`mode` 为 `code`（由程序判定）、`judged`（模型阅读程序收集的依据）或 `decision`（决策模型可以回答的是非题）。`needs` 是 `card` 和/或 `model`。无法在某个世界上运行的检查会抛出 `CheckSkipped`，报告里会连同原因把它列为跳过，而不是算作没问题。`runChecks`（`run.ts`）运行被要求的检查包；不是 `code` 的检查只在 `deep` 时运行（`deep: 'decision'` 还会运行 `decision` 类），否则列为跳过。一次运行把世界的每一部分只读一遍，供它所有的检查共用（`loaded.ts`，即该次运行输入里的 `memo`）。
- **一致性**（`consistency.ts`）包装 `checkWorld`（开始故事时的校验）、对由世界文件生成的临时故事运行的 `lintWorld`（`worlds/scratch.ts`，与触发器检查共用）、对同样对象含义相同的追踪数值（`duplicateValues`，带一个小的同义词表）、别名和名称冲突，世界自带的提示词（把 `copyWorldPrompts` 复制到临时文件夹），以及没有解析器读取的字段（`unread-fields`：`Reader.unreadBy` 运行每种实体真正的解析器，返回它从未看过的键，因此不需要另外维护一份字段清单）。
- **对照**（`fidelity.ts`、`card-evidence.ts`）基于 `CardEvidence`：世界所依据的角色卡，或者等待更新它的新卡，同时带上导入记录所对应的旧卡。`madeInto` 说明每个片段变成了世界的哪些部分：角色、地点等实体按导入的名册和分类（`originOf`）确定，背景条目和 `world.json` 按它们的词项在片段中所占比例确定（`terms.ts`；背景条目自己不记录来源）。代码检查包括：导入读取过的片段的覆盖情况、名字能否在卡里找到、数字是否保留，以及有新卡时世界尚未写到的改动（`matchPieces`、`diffText`）。由模型判断的 `card-fidelity` 对每份文档询问丢失和编造的事实，每条都附一段必须出现在其来源文本里的引文（`comparisonProblem`），至多 40 份文档，每份每类至多六条。
- **质量**（`quality.ts`）有三个代码检查（角色阵容、地点、世界对自身的说明）、`sheet-playable`（决策：决策模型有把握时经 `verdictOf` 由导入的决策模型回答，否则由语言模型回答）和 `world-gaps`（对世界概要由模型判断；每个缺口必须指明概要里的某个 key 或世界）。
- **可玩性**（`playability.ts`）看每个可扮演角色的第一场景：`first-scene`（代码：起始地点、出路、同伴或物品）和 `opening-playable`（决策：开场白与该场景，经 `verdictOf`）。
- **判断复用导入的运行器。** 由模型判断的检查拿到的是调用它的工具的 `ImportContext`（`contextOf`），因此聊天所用的模型、`importReasoning`、`importTemperature`、token 上限、超时、并发数和 `importDecisions` 都照样生效，不需要新增任何配置。
- **按含义查找**（`similar.ts`、`semantic.ts`）。`ImportContext.embed` 用所选的嵌入提供方做嵌入（没有提供方时以 `NoEmbeddingService` 拒绝）。`candidates` 返回检查自己的过滤条件允许的、最接近的配对，余弦阈值故意设得很低、至多 12 对，因为接近只用来挑出要问什么，不决定任何事。`duplicate-values-meaning`、`name-near`（也按嵌套名称）和 `lore-conflict`（日期不相交的条目不会配对）是基于这些配对的 `decision` 检查：先走 `verdictOf`；`lore-conflict` 之后再让语言模型给出结论，并要求引用两个条目各自的原文，引文必须能在条目里找到（`conflictProblem`）。`card-coverage` 仍是 `code` 检查，但运行带模型时，会先对每个未被覆盖的片段询问最接近的几份文档，再报告它。向量按文本哈希保存在 `<world>/.checks/vectors.json`（float32、base64，保留最新 4000 条），模型或维度变化时会丢弃。助手的 `create_world_element` 和 `replace_world_element` 传入 `refuseUnread`，用 `Reader.unreadBy` 拒绝没有任何解析器会读的字段。
- **结果**按检查分别保存在 `<world>/.checks/results.json`（`results.ts`）；每次运行会对照这次运行的检查上次保存的结果，说明多少条是新的、哪些已经消失。与 `.import` 一样，点开头的文件夹从不属于已发布的世界或翻译。
- **工具与命令。** `check_world`、`check_card`（带 `version`）、`check_quality`、`check_play`（都带 `deep`）和 `check_list` 是世界创作聊天的工具（`tools.ts`）。命令 `/check`、`/check-all`、`/check-world`、`/check-card`、`/check-quality` 和 `/check-play` 是注册到 DSH 指令注册表的命令（`host/checks/commands.ts`，`/import-st` 在 `host/import/tools.ts`），所以输入框会列出并补全它们；运行时把通知 `checks/notice` 交给助手。
- **在导入流程中。** `finish`、`structureImport` 和 `card_update_finish` 通过 `checkImported` 运行所有由程序判定的检查并保存结果（导入带有决策模型时，`decision` 类检查也会运行）；`import_finish` 和 `card_update_finish` 把发现作为 `checks` 返回。审阅提示词要求助手依据它们行动，并在卡片或发现需要时运行 deep 检查。更新消息要求助手在结束之前用 `version: new` 运行 `check_card`。

## 提示词

导入指令全部位于 `import/` 下的文件中，具体规则见[提示词系统规范](./prompt-system)。它们使用用户开始导入时的语言；主机为分类器与名册构造的标签也使用该语言。

导入后的复查可调整生成的世界文件，也可在卡片要求叙述风格或角色行为时写入世界的 `roleplay/persona`、`roleplay/style` 和 `roleplay/character-style`。其他提示词属于规则，创作助手无权修改。
