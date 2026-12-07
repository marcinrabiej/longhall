---
name: release-review
description: Review a planned or completed release against Longhall orders, branches, worktrees and deployment evidence. Use before or after a release or when asked what shipped and what remains.
---

# Release review

Produce a per-item status: verified in production, on the release branch awaiting deployment, unmerged, or uncommitted. Report unrelated/orphaned branches separately. This review does not authorize commits, merges, pushes, deployments or branch deletion.

1. List orders for the release, including closed orders for a historical review. Read each brief, result and worker report to recover its repository, branch, commits and release target. Do not infer completion from the order status alone.
2. Read each project's release instructions. Refresh remote refs if appropriate, then check whether the work reached the release branch and the default branch. Account for squash/cherry-pick workflows using the project's checks; ancestry alone can be misleading. Check whether local commits were pushed. Inspect Longhall worktrees for uncommitted changes and recent unmerged branches without an order.
3. Verify production using the project's documented evidence: deployed commit/version, release endpoint or deployment record. A successful build, merge or tag alone is not proof of deployment. If production cannot be verified, say so.
4. Report each order, its status, branch, evidence and missing next step/owner. Separate uncommitted work and orphaned branches. Identify decisions that need the user.
5. Send missing implementation or verification steps to the responsible worker with the evidence. Ask the user to close verified completed orders; do not mark them done automatically.
