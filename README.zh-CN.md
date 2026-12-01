# SpriteDash MCP

[English](README.md) · [本地 MCP 接入指南](https://spritedash.com/godot-mcp)

在本地检查 2D 精灵图集、导出 Phaser 3 或 Godot 4 格式，或者用编码助手创建可试玩的 Phaser 场景。SpriteDash 提供命令行和使用 stdio 传输的 MCP 服务。本地工具无需 SpriteDash 账号、API Key 或在线生成服务。

![换入示例精灵与刀光后的怪潮生存试玩](docs/assets/arena-survivor.png)

## 先在本地跑通

需要 Node.js 22 或更高版本。在本仓库的本地目录执行：

```sh
npm ci
npx --yes --package . -- spritedash-atlas check fixtures/atlas/good/atlas.json fixtures/atlas/good/sheet.png
npx --yes --package . -- spritedash-atlas export fixtures/atlas/good/atlas.json fixtures/atlas/good/sheet.png --engine phaser3 --out-dir ./out/phaser
npx --yes --package . -- spritedash-atlas export fixtures/atlas/good/atlas.json fixtures/atlas/good/sheet.png --engine godot4 --out-dir ./out/godot
```

下面的反例带有 8 px 脚底基线偏移，可用来检验错误输出：

```sh
npx --yes --package . -- spritedash-atlas check fixtures/atlas/bad/atlas.json fixtures/atlas/bad/sheet.png
```

该反例返回 `BASELINE_CLIPPING`，指出 frame 2 超出声明基线 8 px，允许上限为 2 px。检查通过返回 `0`，校验失败返回 `1`，用法或运行错误返回 `2`。脚本可加 `--json` 读取结构化结果。

### 安装已发布的 npm 版本

使用 Node.js 22 或更高版本。脚本和客户端配置建议固定已发布的版本。[npm 软件包](https://www.npmjs.com/package/spritedash-mcp/v/0.1.0)

```sh
npm exec --yes --package=spritedash-mcp@0.1.0 -- spritedash-atlas check ./atlas.json ./sheet.png
npm exec --yes --package=spritedash-mcp@0.1.0 -- spritedash-mcp
```

第二条命令为 MCP 客户端开启 stdio 会话。首次安装需要访问 npm。安装后的图集检查、引擎导出和 Phaser 样例脚手架可离线执行。

## 接入编码助手

先在仓库运行 `npm ci`。在客户端配置中填写 `bin/spritedash-mcp.mjs` 的绝对路径。

### Cursor 或 Windsurf

Cursor 使用项目的 `.cursor/mcp.json`。Windsurf Cascade 在 MCP 设置中打开原始配置编辑器。macOS 和 Linux 的旧版配置位于 `~/.codeium/windsurf/mcp_config.json`。如果已有服务，将条目合并到现有的 `mcpServers`。新版 Devin Local 请按其文档选择配置位置。[Cursor MCP 文档](https://prod.cursor.com/docs/mcp) · [Windsurf MCP 与现行客户端文档](https://docs.windsurf.com/windsurf/cascade/mcp)

```json
{
  "mcpServers": {
    "spritedash": {
      "command": "node",
      "args": ["/absolute/path/to/spritedash-mcp/bin/spritedash-mcp.mjs"]
    }
  }
}
```

### Claude Code 或 Codex

```sh
claude mcp add --transport stdio spritedash -- node /absolute/path/to/spritedash-mcp/bin/spritedash-mcp.mjs
codex mcp add spritedash -- node /absolute/path/to/spritedash-mcp/bin/spritedash-mcp.mjs
```

新开一个会话并检查工具列表。Claude Code 使用 `/mcp`，Codex 使用 `codex mcp list`。通过 npm 安装时保留 stdio 配置，将命令设为 `npm`，参数设为 `["exec", "--yes", "--package=spritedash-mcp@0.1.0", "--", "spritedash-mcp"]`。[Claude Code MCP 文档](https://code.claude.com/docs/en/mcp) · [Codex MCP 文档](https://learn.chatgpt.com/docs/extend/mcp)

### DeepSeek 与 Godot

使用 DeepSeek 模型时，通过支持 MCP 的宿主连接，例如使用官方 DeepSeek Harness 的 `@deepseek-ai/dsh-mcp-client` 插件声明 stdio 服务，再填入上面的本地启动命令。DeepSeek 聊天网页和模型 API 不负责启动本地 stdio 进程。Godot 是文件导入目标。先在编码助手里调用 MCP，再把结果导入 Godot。[DeepSeek Harness MCP 文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-client/README.md) · [Godot AnimatedSprite2D 文档](https://docs.godotengine.org/en/stable/classes/class_animatedsprite2d.html)

在 DeepSeek Harness 中，把这条配置加到助手所在的作用域。

```yaml
- id: mcp-spritedash
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    serverName: spritedash
    transport: stdio
    command: node
    args: ['/absolute/path/to/spritedash-mcp/bin/spritedash-mcp.mjs']
```

### 本地工具

| 工具 | 输入 | 结果 |
| --- | --- | --- |
| `local_validate_atlas` | `atlasPath`、`sheetPath` | Atlas v1 JSON 及其 PNG 的校验报告 |
| `local_export_engine_atlas` | `atlasPath`、`sheetPath`、`engine`（`phaser3` 或 `godot4`）、`outDir` | 指定本地目录中的引擎文件 |
| `local_scaffold_whitebox` | `outDir` | 可试玩、可修改的 Phaser 白盒项目 |

可以请助手“检查正常和错误两组图集，说明失败原因，再把通过的图集导出为 Phaser 格式”。把输入路径放在预期的项目范围内，并选择新的输出目录。

## 使用导出文件

- **Phaser 3** 用 `this.load.atlas('hero', 'path/sheet.png', 'path/atlas.phaser.json')` 加载导出的 PNG 和 JSON。正常夹具使用 `practice_0000` 这类帧名，游戏可据此设置动画播放顺序与时长。
- **Godot 4** 将 `frames.tres` 及其同目录的 `sheet.png` 放入同一个项目文件夹。把资源赋给 `AnimatedSprite2D` 节点的 **Sprite Frames** 属性。

## 试玩离线示例

```sh
npm run build
python3 -m http.server 4173 --bind 127.0.0.1 --directory examples/arena-survivor-phaser
```

打开 [127.0.0.1:4173](http://127.0.0.1:4173)。构建会把已安装的 Phaser 依赖复制到示例目录。随后仅靠本地静态服务器即可试玩，无需账号或 CDN。玩法和换皮说明见[示例目录](examples/arena-survivor-phaser/)。

![对比黑底刀光与透明叠加后的刀光](docs/assets/slash-comparison.webp)

## 编码助手技能

仓库提供 2D 素材工作流和游戏音效验收说明。技能与 CLI、MCP 配合使用，沿用编码助手原有权限。Skills CLI 需要 Node.js 22.20 或更高版本。下面的命令使用随仓库附带的技能。[Skills CLI 文档](https://github.com/vercel-labs/skills/blob/main/docs/commands.md#skills-add)

```sh
npx skills add /absolute/path/to/spritedash-mcp --skill spritedash-2d-pipeline
npx skills add /absolute/path/to/spritedash-mcp --skill game-sfx-craft
```

## 如何选择

| 需求 | 入口 |
| --- | --- |
| 在 CI 里复现图集检查、引擎转换 | `spritedash-atlas` |
| 在编码助手会话中使用同一套检查和导出 | 本地 SpriteDash MCP |
| 绘制角色或手工打包纹理 | 用熟悉的图像编辑器或打包器，再检查符合 Atlas v1 的输出 |
| 把素材接入战斗和动画逻辑 | 将导出文件带入 Phaser 3 或 Godot 4 项目 |
| 自动操作 Godot 编辑器 | 使用单独的编辑器集成工具 |

## 本地与托管服务状态

三个本地 stdio 工具无需 SpriteDash 账号或 `SPRITEDASH_API_KEY`。[本地配置指南](https://spritedash.com/godot-mcp?lang=zh)。

登录 Web 工作台后可生成图像、动作和特效，以及音效。可在[账单页购买一次性积分包](https://spritedash.com/pricing?lang=zh#studio-availability)。托管 HTTP MCP 暂未公开，服务状态以官网实时说明为准。

引擎使用参考[可试玩攻击示例与 Godot/Phaser 下载](https://spritedash.com/ai-sprite-sheet-generator?lang=zh#combat-move-pack)。

只有 PNG 时，可以在[浏览器精灵图工具](https://spritedash.com/sprite-sheet-animator#local-tool)本地切图、预览动画、检查基线漂移和下载引擎 ZIP。

## Smithery 旧版兼容配置

[`smithery.yaml`](smithery.yaml) 用旧版格式描述本地 stdio 命令。在仓库安装依赖后可按其中的命令启动。Smithery 已于 2026 年 10 月 31 日停止托管连接、CLI 和账号服务，保留公开的非代理目录。 [服务公告](https://www.smithery.ai/future)

## 贡献与许可证

开发流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，安全问题私下报告见 [SECURITY.md](SECURITY.md)。项目代码使用 [Apache-2.0](LICENSE)，Phaser 3 和示例中的源素材保留各自的许可证声明。
