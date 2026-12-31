# DSH Agentic Roleplay

[![Quality gate status](https://sonarcloud.io/api/project_badges/measure?project=Firefox2100_dsh-agentic-roleplay&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=Firefox2100_dsh-agentic-roleplay) [![Reliability Rating](https://sonarcloud.io/api/project_badges/measure?project=Firefox2100_dsh-agentic-roleplay&metric=reliability_rating)](https://sonarcloud.io/summary/new_code?id=Firefox2100_dsh-agentic-roleplay) [![Security Rating](https://sonarcloud.io/api/project_badges/measure?project=Firefox2100_dsh-agentic-roleplay&metric=security_rating)](https://sonarcloud.io/summary/new_code?id=Firefox2100_dsh-agentic-roleplay)

[English](README.md) | 简体中文

面向 [DeepSeek Harness](https://github.com/deepseek-ai/DeepSeek-Harness) 的持久化、由智能体驱动的角色扮演。创建一个世界，选择扮演的角色，进入一个会不断演变的故事，其中的角色会自己做出决定。

这个 bundle 没有把角色扮演当作一条很长的提示词，而是把游戏主持人、角色决策、记录整理、世界创作和媒体工作分开处理。故事保存着结构化的状态：发生过什么、每个角色感知到并记住了什么、人和物在哪里、关系如何变化，以及还有哪些可能性悬而未决。

## 有何不同

- 角色依据自己的目标、关系、认知、记忆和当前处境行动，而不是依据世界里存储的所有信息。
- 剧情线提供方向和压力，但不预设结局。玩家的选择和角色的自主行动决定故事如何发展。
- 世界以文件系统为先，会话使用 SQLite。检查点、分支、可阅读的记录和可恢复的归档在保留故事的同时，无需重建其设定。
- 可选的基于 rclone 的同步在设备之间移动世界、故事、提示词和其他共享内容。冲突会保留下来供你审阅，而不是悄悄覆盖任何一份副本。
- 世界创作都在 DSH 内完成。编辑器、需要确认的创作助手、可恢复的角色卡导入、角色卡更新和相互隔离的试玩，覆盖了从素材到可玩世界的全过程。
- 媒体是可选的。纯文字游玩不需要图像、语音、嵌入或重排序服务；提供者插件会带来角色肖像、配音场景、语音输入和更丰富的回忆。

该 bundle 包含完整的角色扮演界面、有边界的游戏主持人循环、自主的角色与势力活动、以故事时间计的记忆、关系与认知、地点与物品、剧情线、触发器与世界自定义命令、可复用的玩家形象、世界创作，以及语音和图像工作流。

本项目由 [Firefox2100](https://github.com/Firefox2100) 独立维护，并非 DeepSeek Harness 的官方项目。

## 文档

- [英文文档](https://firefox2100.github.io/dsh-agentic-roleplay/docs/intro)
- [简体中文文档](https://firefox2100.github.io/dsh-agentic-roleplay/zh-Hans/docs/intro)
- [安装](https://firefox2100.github.io/dsh-agentic-roleplay/zh-Hans/docs/getting-started/installation)
- [世界创作](https://firefox2100.github.io/dsh-agentic-roleplay/zh-Hans/docs/authoring/overview)
- [设备间同步](https://firefox2100.github.io/dsh-agentic-roleplay/zh-Hans/docs/playing/sync)
- [世界格式](https://firefox2100.github.io/dsh-agentic-roleplay/zh-Hans/docs/world-format/overview)
- [插件开发](https://firefox2100.github.io/dsh-agentic-roleplay/zh-Hans/docs/developers/architecture)
- [维护者指南](https://firefox2100.github.io/dsh-agentic-roleplay/zh-Hans/docs/maintainers/overview)

## 软件包

| 软件包 | 作用 |
|---|---|
| `@dsh-agentic-roleplay/all` | 可安装的 bundle，包含完整体验。 |
| `@dsh-agentic-roleplay/core` | 界面、编排、创作、媒体和文件系统集成。 |
| `@dsh-agentic-roleplay/state` | 独立的 DSH 服务，提供会话数据库、仓库、回忆和面向模型的记录工具。 |
| `dsh-roleplay-model` | 私有的规范模型包，会被打包进已发布的插件。 |

## 安装

把完整的 bundle 安装到 DSH 配置档案（profile）中：

```bash
dsh plugin --profile <profile> add @dsh-agentic-roleplay/all
```

重启该配置档案，然后在 **设置 → Role Play** 中配置存储根目录。AI 功能由兼容的提供者插件提供，参见 [AI 服务](https://firefox2100.github.io/dsh-agentic-roleplay/zh-Hans/docs/getting-started/ai-services)。

新用户可以在“世界”页面添加自带的示例世界 *Blackwater Observatory*，查看它的构成，并在配置好语言模型后立即开始一个会话。

## 开发

```sh
pnpm install
pnpm run typecheck
pnpm run test
pnpm run build
```

需要 Node.js 24.22.3 或更高版本（或 26.13.1 及以上）和 pnpm。修改持久化数据、智能体循环、提示词或 DSH 集成之前，请先阅读[维护者指南](https://firefox2100.github.io/dsh-agentic-roleplay/zh-Hans/docs/maintainers/overview)。

## 许可证

[GPL-3.0-only](LICENSE)
