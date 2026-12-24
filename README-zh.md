# Codex WebUI

<p align="center">
  <strong>由真实 Codex app-server 驱动、可在局域网访问的本地 WebUI。</strong>
</p>

<p align="center">
  <a href="./README.md">English</a> ·
  <a href="./CONTRIBUTING.md">贡献指南</a> ·
  <a href="./SECURITY.md">安全政策</a>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/github/license/DAQINCHA/codex-webui?style=flat-square"></a>
  <a href="https://github.com/DAQINCHA/codex-webui/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/DAQINCHA/codex-webui?style=flat-square"></a>
  <a href="https://github.com/DAQINCHA/codex-webui/issues"><img alt="GitHub Issues" src="https://img.shields.io/github/issues/DAQINCHA/codex-webui?style=flat-square"></a>
</p>

> [!IMPORTANT]
> 这是一个**非官方社区项目**，与 OpenAI 没有隶属、背书或维护关系。OpenAI、Codex 及相关标识归其各自权利人所有。

Codex WebUI 直接连接 `codex app-server --stdio`，通过响应式浏览器界面提供本地 Codex 体验。模型列表、历史会话、流式回答、工具活动、审批请求、Diff 和 Token 使用量均来自真实 app-server，而不是前端静态模拟。

![Codex WebUI 桌面截图](./docs/assets/overview.png)

## 主要功能

- 通过 HTTP + SSE 桥接真实 `codex app-server --stdio`
- 真实模型目录、推理强度、历史 Thread 和流式 Turn
- 输入 `/` 查看命令，`/skills` 选择技能。打开已有会话后，等任务和队列结束，输入 `/compact` 压缩上下文。管理员可在「工具与设置 → 任务模板」管理模板和快捷命令。
- 界面固定为简体中文，手机自动使用简洁布局。侧栏底部的主题按钮依次切换跟随系统、浅色和深色。支持通知的安全环境下，可点铃铛开关任务完成通知。
- 点击侧栏底部的 ⓘ 查看剩余额度和重置时间。打开已有会话后，这里还会显示上下文用量和会话编号。
- 命令、文件修改、网络和权限审批框
- 支持 **Allow once**、**Allow similar commands** 和会话级授权
- 工具动画和执行状态由真实 item/turn 通知驱动
- Unified / Split Diff、自动换行、全部展开/收起、Undo 和 Reapply
- 常用 Markdown 排版、表格、代码块和链接，数学公式保留原文
- 带目录边界检查的项目文件夹选择器
- Codex 风格的侧栏账号身份，支持姓名、同源代理头像 fallback 和套餐
- 顶栏可打开右侧面板，在“新标签页”选择旁聊、审阅、浏览器、文件或子任务。
- 使用统一 Codex 风格 token 的浅色/深色界面，以及灰色透明背景的单色 Codex Knot
- 长会话先显示最近 5 轮。向上滚动到顶部附近，或点击「加载更早的消息」，每次再加载 5 轮并保持阅读位置。
- 桌面与移动端响应式布局，手机端使用全屏右侧面板
- 移动端点击会话侧栏外的内容区或新建会话时，侧栏自动收起
- 默认只监听 localhost；局域网访问需显式启用认证

## 环境要求

- Node.js 24 或更高版本，WebUI 无需安装 npm 依赖或打包
- 已安装并完成登录的 [OpenAI Codex CLI](https://www.npmjs.com/package/@openai/codex)
- Git，用于 Review 的 Undo/Reapply
- 推荐 macOS 或 Linux；Windows 尚未完整测试

如未安装 Codex CLI：

```bash
npm install -g @openai/codex
codex
```

请先完成 Codex 登录，再启动本项目。

## 快速开始

```bash
node server.js
```

本机打开：

```text
http://127.0.0.1:8899
```

默认只监听 localhost。点击 Composer 或侧栏中的文件夹按钮，即可选择 Codex 的工作目录。

点击「＋」或直接粘贴文件，单个附件上限为 25 MiB。图片缩略图和文件卡片显示在正文上方，可以逐个移除。发送时，PNG、JPEG、GIF 和 WebP 会作为图片发给 Codex，其他文件会附上本地读取路径。从草稿移除附件后，已上传的文件仍保存在 `data/uploads/`。

助手回复里的本地图片链接、文件路径和 AI 生图可以直接预览。点击图片可放大、下载原图，带空格的路径可以用引号或反引号括起来。本地图片上限为 25 MiB。大图优先用 `ffmpeg` 生成内存缩略图，无法生成时显示原图。普通外部图片链接仍需点击查看。

保存在 `$CODEX_HOME/generated_images` 的生成图按对话授权。团队成员在对应工作区打开团队对话即可查看，管理员的私人对话不在团队入口展示。文件浏览和普通下载仍不能访问 `.codex`。

在 `services` 下运行且同级存在 `blender/projects` 时，新旧对话里的图片和视频都能用以下写法。原文保留，预览和下载使用服务器上的同一份文件。带服务器名的路径只认本机名、本机的 `.local` 名称或 WebUI 监听的地址。不会连接其他共享服务器，也不会猜测 Windows 盘符。团队仍受当前工作区限制。

- Windows 共享路径 `\\主机名\blender\projects\项目\预览.png`
- Mac 共享地址 `smb://主机名/blender/projects/项目/预览.png` 或 Finder 挂载路径 `/Volumes/blender/projects/项目/预览.png`
- Linux 上对应的本机路径，例如 `/mnt/ssd/blender/projects/项目/预览.png`

助手回复里的本地视频链接和路径会在正文下方显示预览，单条回复最多显示 6 个。点击封面播放，也可以放大或下载。支持 MP4、MOV、M4V、WebM 和 OGV，沿用文件下载的访问范围和 512 MiB 上限。浏览器解码不了的视频可下载后播放。服务器能找到 `ffmpeg` 时会截取一帧做封面，只缓存在内存中。

### macOS 桌面版

在装有 Xcode 或 Command Line Tools 的 Mac 上，从项目根目录执行以下命令。桌面版使用 Swift 和系统内置的 WebKit，目标系统为 macOS 13 或更高版本。

```bash
./shells/swift/build.sh
open "shells/swift/build/Codex WebUI.app"
```

- **首次打开**　选择「使用这台 Mac」或「连接远程设备」。旧版记住的是本机时，升级后需重新选一次。已保存的远程设备会保留。本机启动失败时，点「查看原因」了解详情，也可以直接改连远程设备。
- **连接远程服务器**　填写可信的局域网或 Tailscale 服务地址，在登录页输入密码。只连远程时，Mac 无需安装 Node.js 或 Codex CLI。之后可按 ⇧⌘N 添加其他设备。
- **连接本机**　先检查 `127.0.0.1:8899`，已有 Codex WebUI 就直接使用。端口空闲时会用本机项目启动服务，需要上面的运行环境。将 App 移到「应用程序」后，可在「设备 → 指定本机项目目录」选择包含 `server.js` 的项目根目录。
- **切换和通知**　点顶栏设备名或按 ⌘1 至 ⌘9 切换，也可在「设备」菜单中另开窗口。在侧栏铃铛里开启系统通知，点击通知可回到原窗口的对应会话。

关闭最后一个窗口会退出 App，并停止它启动的本机服务，正在执行的本机任务可能中断。远程服务和独立启动的本机服务会继续运行。

### 局域网密码

如需同时开放局域网和 Tailscale，请将下方两个示例地址换成本机对应的 IPv4 地址，局域网前缀长度按实际网络填写。

```bash
CODEX_WEBUI_LISTEN=192.168.1.20/24,100.90.80.70/10 \
CODEX_WEBUI_SETUP_HOST=100.90.80.70 node server.js
```

此模式保留本机入口。每个外部地址只接收对应网段的连接，请通过 IP 地址访问。首次设置只能在指定的 Tailscale 地址完成，任何能直连该地址的设备均可抢先设置。设好后两个网络共用密码。局域网直连使用明文 HTTP，仅在可信网络使用。

未配置认证变量时，可以直接监听局域网：

```bash
HOST=0.0.0.0 node server.js
```

首个通过局域网访问的浏览器会看到密码设置页。确认至少 12 个字符的密码后，Codex WebUI 只把加盐后的 `scrypt` 凭据保存在 `data/codex-webui-auth.json`，并立即登录当前浏览器；服务重启后会显示普通登录页。由于第一个可访问该地址的局域网客户端拥有初始化权，请只在可信网络中完成首次设置。

无人值守部署也可以在启动时直接指定密码：

```bash
HOST=0.0.0.0 CODEX_WEBUI_PASSWORD='use-a-long-random-password' node server.js
```

localhost 仍可直接访问。局域网客户端在设置或输入密码前，无法访问应用模块、HTTP API 和事件流。认证成功后使用签名的 `HttpOnly`、`SameSite=Strict` 会话 Cookie。

### 团队空间

团队入口默认关闭。管理员在「工具与设置 → 团队管理」添加团队工作区、设置独立的团队密码，再开启访问。开启后可复制局域网和 Tailscale 地址，具体取决于管理员端已有的监听地址。只监听本机时，没有可对外分享的地址。修改团队密码后，团队成员需要重新登录。关闭访问会停止监听团队端口。

- 管理员可改显示名称、设默认工作区、移除工作区。移除时会请求中断相关团队任务、清空待发队列，保留文件和对话。重新添加相同真实目录可以恢复分组。
- 点击侧栏底部菜单图标右侧的「团队空间」，即可查看管理员开放的工作区。只有一个工作区也能展开，当前工作区旁有对勾。切换只影响当前标签页。每个工作区单独保存团队的对话归属、置顶、分支和附件。同一工作区的团队成员可以互相查看和操作对话。
- 所有工作区共用管理员的任务模板和快捷命令。团队成员可查看和使用全部模板，只有管理员可在网页中新建、修改和删除。保存后，已打开的团队页面会自动更新。
- 「新建文件夹」只整理对话。可拖动对话或用「… → 移至文件夹」，手机上也可以长按拖动。文件夹旁的「＋」直接新建对话。「…」可改名、排序、删除或为当前浏览器设定默认文件夹。删除文件夹保留对话。输入框旁的文件夹按钮可以选择归属。

`data/team/workspaces/` 保存团队对话归属、分组和附件，`data/team-access.json` 保存团队密码摘要和工作区配置。升级或迁移时请一起保留这两项。

**只开放给可信的人。** 两个入口共用 Codex 登录、额度、进程和 `CODEX_HOME`。其他 Codex 客户端仍可能看到团队对话。网页限制工作区选择、文件浏览和历史访问。团队成员可以选择完全访问权限，通过命令读取或修改授权目录之外的内容、访问本机和网络服务。移除共享不会撤销已经执行的操作。

## 配置

升级时沿用原有的 `$CODEX_HOME/codex-webui-auth.json`，不移动文件。显式指定的凭据路径优先。

可复制示例配置：

```bash
cp .env.example .env
```

已有配置文件时可用 `node --env-file=.env server.js` 启动，也可以显式导出变量。

```bash
export HOST=0.0.0.0
export PORT=8899
export CODEX_WEBUI_ACCESS_TOKEN="$(openssl rand -hex 32)"
export CODEX_WEBUI_CWD="$HOME/projects/my-project"
export CODEX_WEBUI_REVIEW_ROOT="$HOME/projects/my-project"
node server.js
```

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | HTTP 监听地址 |
| `PORT` | `8899` | HTTP 端口 |
| `CODEX_WEBUI_TEAM_PORT` | 管理员端口加 1 | 开启团队访问后使用的独立端口，默认 `8900`。沿用管理员端的监听地址和来源网段限制。 |
| `CODEX_WEBUI_PASSWORD` | 未设置 | 可选的局域网浏览器登录密码；设置后跳过首次初始化页 |
| `CODEX_WEBUI_DATA_DIR` | `data/` | 新凭据与附件的存放目录 |
| `CODEX_WEBUI_AUTH_STORE` | `data/codex-webui-auth.json` | 首次初始化生成的加盐密码凭据文件 |
| `CODEX_WEBUI_ACCESS_TOKEN` | 未设置 | Basic/Bearer 客户端兼容密钥；未配置密码时也可用于浏览器登录，用户名为 `codex` |
| `CODEX_WEBUI_CWD` | 仓库目录 | Codex 初始工作目录 |
| `CODEX_WEBUI_WORKSPACE_ROOTS` | 自动识别 | 附加工作区，用冒号分隔。上级目录名为 `services` 时默认包含它和同级存在的 `blender`、`comfyui`。空串关闭附加目录，保留主目录和初始工作目录。设为 `/` 可从系统根目录浏览，登录设备也能搜索和下载服务账号可读的文件，敏感路径过滤仍生效。 |
| `CODEX_WEBUI_REVIEW_ROOT` | 与 `CODEX_WEBUI_CWD` 相同 | 允许 Undo/Reapply 的精确 Git 根目录 |
| `CODEX_HOME` | `~/.codex` | 包含 `auth.json` 的 Codex 状态目录 |
| `CODEX_AUTH_PATH` | `$CODEX_HOME/auth.json` | 可选的 Codex 认证文件精确路径 |

## 安全模型

Codex WebUI 可以在本机批准执行命令和修改文件，应把它视为拥有 Shell 能力的本地开发工具。

- 不要把 `8899` 端口直接暴露到公网。
- 默认只监听 `127.0.0.1`。监听非 localhost 地址时，必须先完成首次密码设置，或配置 `CODEX_WEBUI_PASSWORD` / `CODEX_WEBUI_ACCESS_TOKEN`，受保护的 HTTP 请求才会放行。
- 浏览器 RPC 使用明确白名单，不直接开放 `fs/*`、`config/*` 和 `account/read`。
- 静态文件只从 `public/` 提供，拒绝隐藏路径和符号链接。
- 文件夹浏览会 canonicalize 路径，拒绝通过 symlink 逃逸允许的工作区。
- Review Undo/Reapply 只使用服务端持有的 app-server Diff，拒绝客户端提交 `cwd`/Diff、符号链接补丁和 `.git`、`.env`、`node_modules` 等敏感目标。
- 允许命令前认真阅读审批内容。
- 管理员在本机或通过局域网、Tailscale 等已授权网络访问时，都可以看到 ChatGPT 账号头像。团队版不提供管理员头像。姓名、套餐和退出 Codex 仍限管理员在服务器本机直接访问。
- 只显示 Codex 提供的额度窗口。优先使用 Codex 推送及近期会话中的额度快照，标明快照时间。记录超过 5 分钟时会尝试向 Codex 刷新，超过 24 小时或已过期的快照不会显示。
- 不要在 Issue、截图或公开日志中提交凭据。

漏洞报告方式见 [SECURITY.md](./SECURITY.md)。

## Review 与审批

WebUI 处理真实 app-server 请求，而不是只画一个假的审批卡：

- `item/commandExecution/requestApproval`
- `item/fileChange/requestApproval`
- `item/permissions/requestApproval`

Review 数据来自 `turn/diff/updated`。聚合 Unified Diff 会被解析为文件和 Hunk，并支持：

- Unified / Split 切换
- Word wrap
- 全部展开/收起
- Git Undo（`git apply --reverse`）
- Git Reapply（`git apply`）

Undo/Reapply 被严格限制在配置的仓库根目录中。

工具状态使用 CSS 动画。网页不提供交互式终端，Codex 仍可在授权范围内执行命令。

## 架构

```mermaid
flowchart LR
    Browser[浏览器 UI] <-->|HTTP POST + SSE| Server[Node.js HTTP 服务]
    Server <-->|stdio JSON-RPC| Codex[codex app-server]
    Browser -->|目录 API| Server
    Browser -->|Review Patch API| Server
    Server -->|git apply / reverse| Repo[本地 Git 仓库]
```

主要文件：

| 路径 | 职责 |
| --- | --- |
| `server.js` | HTTP、SSE 消息推送、app-server 进程、目录/配置/Review API |
| `public/app.js`、`public/js/` | 浏览器入口、会话、输入、审批、显示和同步模块 |
| `lib/task-queue.js`、`lib/library.js` | 队列、计划和压缩、技能、会话分支和模板 |
| `public/codex-surfaces.js` | 审批模型、Diff 解析、Split 对齐、Activity 摘要 |
| `public/markdown.js` | 基于 easy-pi 的分段解析和流式更新 |
| `public/rendering.js` | 文件引用、图片和 Markdown 排版 |
| `lib/folder-service.js` | 受限目录浏览 |
| `lib/review-service.js` | 经过校验的 Git Undo/Reapply |
| `test/` | Node.js 单元和集成测试 |

刷新页面即可加载新的前端模块。开发时可用 `node --watch server.js` 监听后端改动。

## 检查与测试

```bash
npm run check
npm test
```

默认只跑本地单元测试。`test/e2e-*.mjs` 需单独运行，前置条件见文件头。`node test/e2e-app-server.mjs` 需要已登录的 Codex。只有加上 `--send-prompt` 才会发送真实提示词。

## Codex 视觉资源

为了复刻 Codex Desktop 体验，仓库当前包含从本地 Codex.app 安装中提取的品牌资源。来源和状态记录在 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) 中。这些资源不属于仓库 MIT License 的授权范围；如果相关权利人提出要求，将移除或替换。

## 已知限制

- Codex app-server 协议仍在演进，不同 CLI 版本之间可能出现变化。
- Undo/Reapply 当前作用于完整聚合 Diff，尚不支持逐 Hunk 操作。
- 项目有意不提供公网部署认证系统。

## 参与贡献

提交 PR 前请阅读 [CONTRIBUTING.md](./CONTRIBUTING.md)。Bug 和功能建议请使用仓库中的 Issue 模板。

## 许可证

项目源码采用 [MIT License](./LICENSE)。第三方组件和可选本地资源适用各自许可证与条款，详见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。
