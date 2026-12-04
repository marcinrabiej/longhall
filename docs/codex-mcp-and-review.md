# Longhall MCP for Codex and automatic approval review

## MCP through the armory

The agent installer already installs the bundled MCP server at `~/.local/share/longhall/mcp.mjs`. Keep its registration in the armory instead of hand-editing generated Codex configuration.

`mcp/longhall.json` in a private armory:

```json
{
  "type": "stdio",
  "command": "node",
  "args": ["~/.local/share/longhall/mcp.mjs"],
  "env": {
    "LONGHALL_URL": "http://localhost:8740",
    "LONGHALL_TOKEN_FILE": "~/.config/longhall/mcp-token"
  }
}
```

Use the reachable hub URL for your installation. Localhost assumes the hub or its tunnel is running on that machine. The token file on each machine must contain a service token with the dispatcher scopes `read,sessions,orders,propose` (mode 0600). Reuse an existing dispatcher token if those scopes are already correct; never put its literal value in the armory or repository.

To add only the Codex target, use `mcp/longhall.longhall.json`:

```json
{"tools":{"only":["codex"]}}
```

Add `longhall` to the `mcp` array in `nodes/<node>.json` for each intended node. Longhall resolves home paths and renders `[mcp_servers.longhall]` in the node's global `~/.codex/config.toml`, preserving unrelated settings.

In the panel, open **Armory > MCP** and review `longhall` under each node's **Codex** target. A prepared canon entry with no existing target entry shows **create**; it does not require **Adopt** (that button imports an existing unmanaged server into the canon). Open the node preview and review all pending changes, then use **Deploy… > Deploy** for each node. Leave **Also take over user values in the way (conflicts)** unchecked unless separately intended. If Codex is not enrolled, enroll that target first. Deployment applies the node's pending armory changes, so review the whole preview.

New Codex threads can then discover `longhall`. An already-running app-server may retain its startup MCP configuration: reconnect/restart that client at a suitable time and verify discovery before starting dependent work. Do not restart active worker conversations just to refresh configuration without authorization.

Smoke check: list MCP tools, call `sessions` with `action: "get"`, the coordinator's machine and `sessionId: "jarl"`. That alias belongs to the hub, resolves by role rather than display name, and requires exactly one active managed, non-adopted Jarl on the selected machine. The local CLI still uses the session UUID or display name.

## Proposed automatic review integration (not enabled by this change)

Verified against the locally installed `codex-cli 0.166.0-alpha.5.1` CLI help and its generated app-server JSON schema:

- `--approve-for-me` routes approvals through automatic review **using the workspace-write sandbox**. It is not a synonym for `danger-full-access` plus `never`.
- `ThreadStartParams`, `ThreadResumeParams` and `TurnStartParams` each expose `approvalsReviewer`. The supported values are `user`, `auto_review` and legacy `guardian_subagent`.
- For app-server threads, use the protocol field rather than appending the interactive CLI flag to `codex app-server`:

```json
{
  "method": "thread/start",
  "params": {
    "cwd": "/path/to/project",
    "approvalPolicy": "on-request",
    "sandbox": "workspace-write",
    "approvalsReviewer": "auto_review"
  }
}
```

A future implementation should validate and persist `approvalsReviewer` in the Longhall Codex recipe; pass it on `thread/start` and `thread/resume`; include it in pending setting overrides and `turn/start` (`sandboxPolicy: {"type":"workspaceWrite"}` for that method). Expose it in the MCP schema, hub service validation and panel, and test transport, resume, setting changes and older CLI compatibility. Do not silently fall back to `never` if automatic review is unavailable. Keep unsupported user-input and authentication flows visible to the user.

The official configuration reference also exposes `approvals_reviewer = "auto_review"` for `on-request` or granular policies. It reviews eligible prompts, not actions already allowed inside the sandbox. For Longhall, prefer per-thread protocol fields over changing the global default.

The reviewer evaluates approval requests; it does not expand sandbox permissions or grant task authorization through the coordinator. Using `never` removes the ordinary approval requests it would review. Full access and automatic review should therefore be separate, clearly described choices. The proposed combination above mirrors CLI help; the presence of a field in the schema alone does not prove end-to-end reviewer behavior on every installed build. Verify with an isolated live thread before shipping that future integration.

Official references: [Codex app-server](https://learn.chatgpt.com/docs/app-server) and [configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference). The installed schema is the version-specific evidence for the fields above.

## Codex session behavior (0.23.15)

New sessions default to `gpt-6.2-astra` with `high` reasoning unless the recipe explicitly selects another model or effort. Existing sessions retain their settings.

Panel and service follow-ups use `turn/steer` for an active Codex turn. Due coordinator batches can join that turn too. An open approval or input request still holds messages; answer its card separately. Explicit `force: false` retains next-turn delivery for ordinary service sends. Unknown transport outcomes are not automatically replayed.

Native `item/tool/requestUserInput` and `mcpServer/elicitation/request` requests are displayed as cards. They are not automatically declined. MCP URL actions require the user to complete the action and confirm it; standard object schemas render fields, while unsupported extended schemas retain a structured response editor.

A role restart sends both `developerInstructions` on resume and a replacement developer message through `thread/inject_items`. Resume alone changes future settings but does not replace the role already in model-visible history. This path requires an app-server supporting `thread/inject_items`; unsupported operations or failed unloads report an error instead of claiming that the restart worked.

The ChatGPT browser extension is app-managed. A standalone Longhall app-server can discover the cached `cua_repl` plugin without having the app's browser access channel. Tool discovery is not an end-to-end browser access test. Do not copy another thread's browser executor identity or access pipe into Longhall. The supported desktop setup is documented in [OpenAI's browser extension guide](https://learn.chatgpt.com/docs/chrome-extension); these session fixes do not implement that desktop access channel.

Codex threads receive concise session-communication instructions on creation and existing threads on their next new turn (one developer-history insertion per policy version). Typed service reports and worker messages are limited to 800 characters without truncation: an oversized report is refused before delivery. `fyi` never wakes an idle session; it is carried with the next actionable message, or delivered into an already-active Codex turn. Replies contain only the missing fact; these communication rules do not call for extra reports or files. User-authored panel messages and decision relay payloads retain their existing limits.

Coordination reports are sent only when the entire assigned task is complete. Intermediate turns, steps, tests and pending user approval do not require reports to Jarl. During work only a genuine blocker or question outside the session's role warrants a message. The hub does not infer task completion from a Codex turn ending.

Async questions offer Deny with an optional reason, sent as an explicit human refusal in the same conversation. Selecting a new model or effort preserves existing permissions; during a running turn it applies to the next turn.
