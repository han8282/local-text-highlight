---
name: local-text-highlight
description: 为用户拥有源码的网站安装、升级、验证或移除 browser-local、文字锚定的 Highlight。Use when adding localStorage-backed Highlights that follow quoted text across content movement, retain middle edits only when both boundaries remain stable, avoid fuzzy wrong matches, and need deterministic Next.js/React integration without a database or private runtime dependency.
---

# Local Text Highlight

使用 CLI 完成确定性改写。只由 Skill 判断页面身份、可选文字范围、视觉合同与发布边界。

## Start

1. 确认用户拥有目标网站源码和部署权限。
2. 读取目标项目的 `AGENTS.md`、站点框架、视觉合同与发布规则。
3. 运行只读检查：

```bash
node <skill-dir>/bin/local-highlight.mjs inspect --project <site-dir>
```

4. WHEN adapter 为 Next.js/React：读取 `references/next-react-adapter.md`。
5. 基于 `assets/local-highlight.config.example.json` 创建项目配置。

## Decide Before Writing

- 确认 `storageKey`；升级现有站点时保持原键不变。
- 为内容发生变化后仍需保留记录的页面使用稳定 `pageKey`。
- 将正文、侧栏、脚注和尾注等允许选择的区域列入 `textSelectors`。
- 将 Logo、媒体、画布、交互控件和 Highlight 自身界面排除。
- 对已有视觉使用 `preserve-existing`；不要让安装过程重设计站点。
- WHEN mount 或页面身份存在多种合理方案：先向用户说明选项并等待确认。

## Plan And Install

1. 运行 dry-run：

```bash
node <skill-dir>/bin/local-highlight.mjs plan \
  --project <site-dir> \
  --config <site-dir>/local-highlight.config.json
```

2. 检查每个生成文件、集成块和冲突。
3. WHEN plan 含 `conflict`：停止；不要手改工具拥有的生成文件绕过保护。
4. 应用计划：

```bash
node <skill-dir>/bin/local-highlight.mjs install \
  --project <site-dir> \
  --config <site-dir>/local-highlight.config.json \
  --write
```

5. 运行验证：

```bash
node <skill-dir>/bin/local-highlight.mjs verify --project <site-dir>
```

6. 运行目标项目的 lint、类型检查、单元测试、production build 和本地浏览器检查。
7. 验证精确引文、正文前移、中部改写、首尾变化、歧义、导入导出、跨页跳转和链接拖选。

## Upgrade

1. 保留项目的 `storageKey` 和稳定页面主键。
2. 运行 `upgrade` dry-run，再运行带 `--write` 的同一命令。
3. 只升级 manifest 管理且哈希未漂移的生成文件和集成块。
4. WHEN 浏览器数据 schema 变化：提供显式迁移；不得静默清空用户记录。

## Remove

1. 先运行 `remove` dry-run。
2. WHEN 工具拥有的文件或集成块已被修改：停止并报告路径。
3. 使用 `remove --write` 删除 manifest 登记内容。
4. 保留项目配置和浏览器 localStorage 数据，除非用户明确要求删除。

## Boundaries

- 不增加数据库、账号、云同步或遥测。
- 不把工具仓作为目标网站的运行时依赖。
- 不在 Skill 中重写 CLI 已拥有的生成逻辑。
- 不模糊匹配歧义引文。
- 不在未获批准时发布 Production。

## Completion

- CLI `verify` 通过。
- 目标项目 lint、类型、测试和 build 通过。
- 真实浏览器行为符合文字锚定合同。
- 工具版本、配置、manifest 和目标站 commit 可追溯。
