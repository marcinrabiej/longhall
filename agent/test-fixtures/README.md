# Parser fixtures

These fixtures preserve the shapes of supported CLI screens and transcript records. Account identifiers, conversation and log UUIDs, project paths, session names, plan names, timestamps, durations and usage readings are synthetic test data. Terminal layouts retain escape sequences, line wrapping, padding and dialog markers because those are inputs to the parsers.

The JSONL step logs are minimal synthetic conversations. The usage screens contain made-up account readings. Fixtures are not examples of a user's real activity or evidence of provider limits, pricing or performance.

When adding a fixture, replace private content and metadata before committing. Update dependent assertions while retaining the parser behavior being tested. Keep configuration and credentials out of fixtures except for clearly artificial strings specifically used to test redaction.

The `permissions-*.ansi` screens (0.16.23) are Claude Code 2.1.322 `/permissions` captures with the rules, directories and paths replaced. `permissions-recent-blocked*.ansi` are reconstructed (no command could be made to be blocked on demand) from the parser's reading of a real 2.1.322 screen of that tab: rows without numbers ("✘ …   Auto mode: [rule]"), the highlighted row's details in a ╌ frame, Enter in the footer only for a row that can be approved; the commands are made up.

The `config-*`, `model-select`, `resume-*`, `mcp-approve-project` and `mcp-server-failed` screens (0.16.28) are Claude Code 2.1.323-2.1.325 captures of `/config`, `/model`, `/resume`, the project MCP servers prompt and an MCP server's menu, with paths and server names replaced.
