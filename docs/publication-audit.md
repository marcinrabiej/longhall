# Publication checklist

Use this checklist for a proposed release or a repository visibility change. Keep detailed findings, original identifiers and incident history in a private report outside the repository. This checklist is not a security certification.

## Review the exact git index

- Inventory every staged path, including hidden files. Confirm that only source, tests, documentation, examples and dependency lockfiles are included.
- Read each staged file in full. Inspect test data and comments as well as executable code. Automated scans supplement this review; they do not replace it.
- Search for credentials, login links, cookies, private keys, personal contact details, infrastructure identifiers, private project names and paths.
- Review captured terminal and transcript fixtures for message content, conversation IDs, attachment names, hidden hyperlinks, timestamps and usage metadata. Use synthetic data and retain parser coverage.
- Review lockfile registry URLs and asset metadata. Do not include raw screenshots, traces, databases, dependency directories, generated bundles or private local configuration.
- Classify secret-scanner findings individually. Document synthetic redaction-test values privately rather than disabling checks for whole test directories.

## Preserve behavior

- Keep examples usable and documentation in English.
- Keep compatibility with existing databases. Do not replace a legacy schema identifier blindly; verify migration, backup, data preservation and rollback behavior using disposable databases.
- Run package tests and builds against an isolated copy of the proposed source tree. Distinguish unit/integration tests from live provider E2E and hosted CI.
- Confirm that every intended change is staged and no unrelated work has been included.

## Freeze and identify the reviewed content

Record the staged file count and the SHA-256 digest of the exact NUL-delimited output of `git ls-files --stage -z` in the private review record. Keep the corresponding path/mode/blob manifest. Every reviewer must use the same frozen index; a change requires another review of the changed content and a new digest.

## Publish only after approval

Confirm the author identity, repository owner and name, visibility, push authorization and any collaborator permissions with the owner. Verify authentication separately. After publishing, check the remote visibility, committed revision and hosted CI result. Build distributable artifacts from committed content, not from a developer's working directory.

Before public distribution, configure a private vulnerability-reporting channel and update [SECURITY.md](../SECURITY.md).
