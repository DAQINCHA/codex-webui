# Codex WebUI

<p align="center">
  <strong>A local, LAN-accessible WebUI for the real Codex app-server.</strong>
</p>

<p align="center">
  <a href="./README-zh.md">简体中文</a> ·
  <a href="./CONTRIBUTING.md">Contributing</a> ·
  <a href="./SECURITY.md">Security</a>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="MIT License" src="https://img.shields.io/github/license/DAQINCHA/codex-webui?style=flat-square"></a>
  <a href="https://github.com/DAQINCHA/codex-webui/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/DAQINCHA/codex-webui?style=flat-square"></a>
  <a href="https://github.com/DAQINCHA/codex-webui/issues"><img alt="GitHub issues" src="https://img.shields.io/github/issues/DAQINCHA/codex-webui?style=flat-square"></a>
</p>

> [!IMPORTANT]
> This is an **unofficial community project**. It is not affiliated with, endorsed by, or maintained by OpenAI. OpenAI and Codex are trademarks of their respective owners.

Codex WebUI connects directly to `codex app-server --stdio` and exposes the local Codex experience through a responsive browser interface. It keeps real threads, models, streaming responses, tool activity, approval requests, diffs, and token usage instead of simulating them in a static frontend.

![Codex WebUI desktop screenshot](./docs/assets/overview.png)

## Highlights

- Real `codex app-server --stdio` bridge over HTTP + SSE
- Real model catalog, reasoning effort options, threads, and streaming turns
- Command, file-change, network, and permission approval surfaces
- Approval scopes such as **Allow once**, **Allow similar commands**, and session-level approval
- Tool activity states driven by real item/turn notifications
- Unified and split diff review, word wrap, expand/collapse, Undo, and Reapply
- Markdown headings, tables, lists, fenced code blocks and links. Formulas remain plain text.
- Project-folder picker with restricted filesystem browsing
- Pinned chats, rename, edit, retry and fork with version navigation. A branch preserves the original conversation and shares the same working files.
- Type `/` to list commands, including `/skills`. The admin manages templates and custom commands under **工具与设置 → 任务模板**. The interface uses Simplified Chinese. The theme button cycles through system, light and dark. `/plan` requests read-only collaboration. `/compact` starts native context compaction.
- While busy, sending queues another turn. Pause, resume, cancel or steer a running turn from the queue. Queues survive a closed tab but are cleared on server restart. Pins, version links and templates are shared in `data/webui-library.json`.
- The admin sidebar shows the account menu button only when the ChatGPT avatar loads successfully
- Open the side panel from the header and use New tab to access Side chat, Review, Browser, Files or Side tasks.
- Light and dark surfaces driven by shared Codex-style color tokens, including the monochrome transparent Codex Knot
- Long conversations open on the latest five turns. Scroll toward the top or select **Load earlier messages** to load five more turns without losing your place.
- Responsive desktop and mobile layouts with a full-screen side panel on phones
- On mobile, tap outside the session sidebar or start a new chat to close it
- Localhost-only by default; authenticated LAN access is opt-in

## Requirements

- Node.js 24 or newer. No npm packages or build step are required for the WebUI.
- [OpenAI Codex CLI](https://www.npmjs.com/package/@openai/codex), installed and authenticated
- Git, for Review Undo/Reapply
- macOS or Linux recommended; Windows has not been fully tested

Install Codex CLI if needed:

```bash
npm install -g @openai/codex
codex
```

Complete the Codex sign-in flow before starting this project.

## Quick start

```bash
node server.js
```

Open:

```text
http://127.0.0.1:8899
```

The default bind address is localhost. Use the folder button in the composer or sidebar to select the project Codex should work in.

Use **Attach files** or paste files into the composer to upload up to 25 MiB per file. Images and files appear above the text as removable previews. WebUI sends PNG, JPEG, GIF, and WebP images directly to Codex and includes local paths for other files when you send the message. Removing an attachment from the draft leaves the uploaded file in `data/uploads/`.

Click a Markdown, text, log, or image link in a chat to preview it. Text previews show up to 512 KiB and include a link to download the complete file.

Assistant replies preview local image links, paths and AI-generated images. Quote paths containing spaces or use inline code. Click a preview to expand or download the original. Local images are limited to 25 MiB. Large images use in-memory `ffmpeg` thumbnails when available and otherwise display the original. Regular external image links open on click.

Access to images in `$CODEX_HOME/generated_images` follows the conversation. Team members can see images in their shared workspace's conversations. Private admin conversations stay out of the team interface. Browsing and general downloads still block `.codex`.

When WebUI runs under `services` alongside `blender/projects`, both old and new replies recognize the following forms for images and videos. The message keeps its original spelling. Previews and downloads resolve to the same local file and keep the workspace's access limits. Use the server's hostname, its `.local` name or an address WebUI listens on. No network share is contacted and no drive letter is assumed.

- Windows UNC paths such as `\\host\blender\projects\project\preview.png`
- Mac SMB URLs such as `smb://host/blender/projects/project/preview.png` or mounted paths such as `/Volumes/blender/projects/project/preview.png`
- Native Linux paths such as `/mnt/ssd/blender/projects/project/preview.png`

Local video paths and links in assistant replies show up to six previews per reply. Click to play inline, expand, or download. MP4, MOV, M4V, WebM, and OGV use the same access rules and 512 MiB limit as file downloads. If your browser cannot decode a video, download it for local playback. When available, `ffmpeg` extracts a poster frame and caches it in memory.

For ChatGPT accounts that expose quota data, the sidebar shows the remaining five-hour and weekly allowance. A spinner marks sessions that are actively working. On touch devices, use the header toggle to open the sidebar.

### macOS desktop app

Build the Swift and WebKit app on a Mac with Xcode or Command Line Tools. Run these commands from the project root. The app targets macOS 13 and later.

```bash
./shells/swift/build.sh
open "shells/swift/build/Codex WebUI.app"
```

On first launch, choose this Mac or a remote server. For remote access, enter a trusted WebUI address and sign in on its login page. Remote connections require no local Node.js or Codex CLI installation. Press ⇧⌘N to add another server or use the device menu to switch servers or open another window. The app remembers the last selected device.

Local mode reuses Codex WebUI at `127.0.0.1:8899` or starts it from the project directory if the port is free. Select the directory containing `server.js` from the device menu if you move the app. Closing the last window stops any local server the app started and can interrupt its tasks. Independently started servers keep running.

### LAN password login

To listen on a LAN and Tailscale together, replace both sample addresses with the server's IPv4 addresses and use the actual LAN prefix length.

```bash
CODEX_WEBUI_LISTEN=192.168.1.20/24,100.90.80.70/10 \
CODEX_WEBUI_SETUP_HOST=100.90.80.70 node server.js
```

Loopback remains available. Use the numeric IP addresses. Each external listener accepts only its own source subnet. Any device reaching the designated Tailscale address directly can claim initial setup. Both networks then require the same password. Use direct HTTP only on trusted networks.

To listen on your LAN, start the server without an authentication variable:

```bash
HOST=0.0.0.0 node server.js
```

The first LAN browser sees a password setup screen. After a password of at least 12 characters is confirmed, Codex WebUI stores only a salted `scrypt` credential in `data/codex-webui-auth.json`, signs in that browser, and requires the password after a restart. Because the first reachable LAN client can claim this setup, complete it only on a trusted network.

For unattended deployments, provide the password at startup instead:

```bash
HOST=0.0.0.0 CODEX_WEBUI_PASSWORD='use-a-long-random-password' node server.js
```

Direct `localhost` access remains available without the password screen. LAN requests must set or enter a password before the main application modules, HTTP APIs, or event streams are available. Successful authentication uses a signed `HttpOnly`, `SameSite=Strict` session cookie.

`CODEX_WEBUI_ACCESS_TOKEN` remains available for compatibility with Basic/Bearer clients. `CODEX_WEBUI_PASSWORD` takes precedence over both the managed password and access token for browser login. Set `CODEX_WEBUI_AUTH_STORE` to move the managed credential file.

### Team spaces

Team access starts disabled. In **工具与设置 → 团队管理**, add a team workspace, choose a separate team password and enable access. Copy the team's LAN or Tailscale address listed there. Both ports use the same configured network interfaces and source restrictions. Changing the team password signs out all team members.

Click **团队空间** next to the menu icon at the bottom of the sidebar to see the workspaces the admin has shared. The list opens even with a single workspace. A checkmark identifies the current workspace. Each tab selects its own workspace. Team members in the same workspace share conversations, folders, pins, archives and uploads. Drag a conversation or use its menu to move it. Deleting a folder preserves its conversations. Removing a workspace requests cancellation of its team tasks and clears pending turns. Adding the same path again restores the organization.

Team members in every workspace can view and use all of the admin's templates and custom commands. Only the admin can create, edit or delete templates in the WebUI. Open team tabs receive changes automatically.

Team conversations use `data/team/workspaces/` for thread membership, folders and uploads. The team password hash and workspace settings live in `data/team-access.json`. Keep both when upgrading or moving the service.

**Only share with trusted people.** Both ports share the Codex account, quota, app-server and `CODEX_HOME`. Other Codex clients may still display team threads. The WebUI filters history and file browsing. Team members can select full access and run commands outside the shared directory with the service account's privileges, including access to local services and the network.

## Configuration

Existing credentials under `$CODEX_HOME/codex-webui-auth.json` continue to work in place. An explicit credential path takes precedence.

Copy the example file if you want custom settings:

```bash
cp .env.example .env
```

To load an environment file, use `node --env-file=.env server.js`. You can also export settings before startup.

```bash
export HOST=0.0.0.0
export PORT=8899
export CODEX_WEBUI_ACCESS_TOKEN="$(openssl rand -hex 32)"
export CODEX_WEBUI_CWD="$HOME/projects/my-project"
export CODEX_WEBUI_REVIEW_ROOT="$HOME/projects/my-project"
node server.js
```

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | HTTP bind address |
| `PORT` | `8899` | HTTP port |
| `CODEX_WEBUI_TEAM_PORT` | `PORT + 1` | Separate team port, normally `8900`. Only listens while team access is enabled. |
| `CODEX_WEBUI_PASSWORD` | unset | Optional browser login password for LAN access; bypasses first-run setup |
| `CODEX_WEBUI_DATA_DIR` | `data/` | Directory for new credentials and uploads |
| `CODEX_WEBUI_AUTH_STORE` | `data/codex-webui-auth.json` | Salted managed password credential created by first-run setup |
| `CODEX_WEBUI_ACCESS_TOKEN` | unset | Compatibility secret for Basic/Bearer clients and browser login when no password is configured; username `codex` |
| `CODEX_WEBUI_CWD` | repository directory | Initial Codex working directory |
| `CODEX_WEBUI_WORKSPACE_ROOTS` | auto | Colon-separated extra roots. Under a `services` directory, defaults to that directory and existing siblings `blender` and `comfyui`. An empty value retains just home and the initial directory. Setting `/` lets signed-in devices browse, search and download files readable by the service account, subject to sensitive path filters. |
| `CODEX_WEBUI_REVIEW_ROOT` | `CODEX_WEBUI_CWD` | Exact Git root allowed for Undo/Reapply |
| `CODEX_HOME` | `~/.codex` | Codex state directory containing `auth.json` |
| `CODEX_AUTH_PATH` | `$CODEX_HOME/auth.json` | Optional explicit Codex authentication file path |

## Security model

Codex WebUI can approve command execution and file changes on your machine. Treat it like a local developer tool with shell access.

- Do **not** expose port `8899` directly to the public Internet.
- The default listener is `127.0.0.1`. A non-localhost listener requires first-run password setup, `CODEX_WEBUI_PASSWORD`, or `CODEX_WEBUI_ACCESS_TOKEN` before protected HTTP requests are accepted.
- Browser RPC uses an explicit allowlist and cannot invoke app-server `fs/*`, `config/*`, or raw account identity methods. Authenticated clients can read filtered quota windows. Codex logout requires direct local access.
- Static files come only from `public/`. Hidden paths and symbolic links are rejected.
- Filesystem browsing canonicalizes paths and rejects symlinks that escape the configured workspace roots.
- Review Undo/Reapply uses server-owned app-server diffs, rejects client-supplied `cwd`/diff data, symbolic-link patches, and sensitive targets such as `.git`, `.env`, and `node_modules`.
- Read approval prompts before allowing commands.
- Admins can click the avatar on localhost or any authorized network to see the ChatGPT plan tier. Team clients cannot access the avatar or plan. The display name requires direct localhost access. The server proxies avatars from approved hosts and keeps email, upstream image URLs and `auth.json` tokens private.
- Never paste credentials into issues, screenshots, or public logs.

See [SECURITY.md](./SECURITY.md) for the reporting policy.

## Review and approvals

The WebUI handles app-server requests instead of drawing fake approval cards:

- `item/commandExecution/requestApproval`
- `item/fileChange/requestApproval`
- `item/permissions/requestApproval`

Review data is driven by `turn/diff/updated`. Unified diffs are parsed into files and hunks, and the Review panel supports:

- Unified / Split view
- Word wrapping
- Expand / Collapse all
- Git-backed Undo (`git apply --reverse`)
- Git-backed Reapply (`git apply`)

Undo/Reapply is deliberately restricted to the configured repository root.

Tool status uses CSS animation. Codex can run approved commands even though the browser has no interactive shell.

## Architecture

```mermaid
flowchart LR
    Browser[Browser UI] <-->|HTTP POST + SSE| Server[Node.js HTTP server]
    Server <-->|stdio JSON-RPC| Codex[codex app-server]
    Browser -->|Folder API| Server
    Browser -->|Review patch API| Server
    Server -->|git apply / reverse| Repo[Local Git repository]
```

Main files:

| Path | Responsibility |
| --- | --- |
| `server.js` | HTTP server, SSE stream, app-server process, folder/config/review APIs |
| `public/app.js` and `public/js/` | Entry, browser state, RPC, threads, approvals, composer, activity, review and workspace selection |
| `lib/task-queue.js` and `lib/library.js` | Queues, skills, branching, pinned threads and templates |
| `public/codex-surfaces.js` | Approval models, unified-diff parsing, split alignment, activity summaries |
| `public/markdown.js` | Block parsing and incremental updates adapted from easy-pi |
| `public/rendering.js` | File citations, images and escaped Markdown |
| `lib/folder-service.js` | Restricted directory browsing |
| `lib/review-service.js` | Validated Git Undo/Reapply operations |
| `test/` | Node.js unit and integration tests |

Refresh the page for frontend changes. Use `node --watch server.js` to watch backend changes.

## Checks and tests

```bash
npm run check
npm test
```

Default tests run locally. Run `test/e2e-*.mjs` files separately after checking their prerequisites. `node test/e2e-app-server.mjs` requires a signed-in CLI. Pass `--send-prompt` to include a real model request.

## Codex visual assets

The repository currently includes Codex-style brand assets extracted from a local Codex.app installation to reproduce the desktop experience. Their source and status are documented in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md). These assets are not covered by this repository's MIT license and may be removed or replaced if requested by the relevant rights holder.

## Known limitations

- The Codex app-server protocol is evolving and may change between CLI versions.
- Undo/Reapply currently operates on the complete aggregated diff, not one hunk at a time.
- Authentication and public-Internet deployment are intentionally out of scope.

## Contributing

Please read [CONTRIBUTING.md](./CONTRIBUTING.md) before submitting a pull request. Bug reports and feature requests can be opened through the repository's Issue templates.

## License

Source code is available under the [MIT License](./LICENSE). Third-party components and optional local assets are covered by their own licenses and terms; see [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
