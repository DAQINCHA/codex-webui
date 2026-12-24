# Security Policy

## Supported version

Security fixes are applied to the latest version on the `main` branch.

## Reporting a vulnerability

Do not publish exploitable details in a public issue. Use GitHub's private vulnerability reporting feature for this repository and include the affected version, reproduction steps, impact, and suggested mitigation if known.

## Security model

Codex WebUI runs commands and edits files through the local Codex app-server. Treat it as a local developer tool, not as a hardened multi-tenant service.

- Do not expose port `8899` directly to the public Internet.
- Keep the optional team port (default `8900`) on trusted networks too. Team members share the owner's Codex login and runtime. Team workspaces separate the WebUI's histories and file views. Full access can run commands as the service user outside those directories and reach other services. Protect the team settings and thread membership files in the data directory.
- The default listener is `127.0.0.1`. A non-localhost listener requires first-run LAN password setup, `CODEX_WEBUI_PASSWORD`, or `CODEX_WEBUI_ACCESS_TOKEN` before protected HTTP requests are accepted. First-run setup must be completed only on a trusted LAN because the first reachable client can claim it.
- Managed LAN passwords are stored only as a salted `scrypt` credential. Browser sessions use signed `HttpOnly`, `SameSite=Strict` cookies; `CODEX_WEBUI_ACCESS_TOKEN` remains the Basic/Bearer compatibility path for non-browser clients.
- Browser HTTP RPC is allowlisted and cannot invoke app-server filesystem, configuration, or raw account identity methods. Authenticated clients can read filtered quota windows. Codex logout requires direct local access.
- Static files are restricted to `public/`. Hidden paths and symbolic links are rejected.
- Folder browsing canonicalizes paths and rejects symbolic links that escape the configured workspace roots.
- Review Undo/Reapply accepts only server-owned app-server diff notifications. Client-supplied `cwd` and diff data, symbolic-link patches, `.git`, `.env`, and `node_modules` targets are rejected.
- Review approval prompts before allowing commands or file changes.
- Secrets must never be committed, included in screenshots, or pasted into Issues.
