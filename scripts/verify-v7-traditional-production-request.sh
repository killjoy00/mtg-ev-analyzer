#!/usr/bin/env bash
set -euo pipefail

request=.github/v7-traditional-production-request.json
pin=research/v7-traditional-addition-artifacts.json
display_digest=$(jq -er '.display_revision.sha256 | select(test("^[0-9a-f]{64}$"))' "$pin")
jq -e --arg digest "$display_digest" '
  .operation == "publish-v7-traditional-additions" and
  .target == "production" and
  .owner_approval == "Deploy to production" and
  .display_zip_sha256 == $digest
' "$request" >/dev/null

dev_run=$(jq -er '.development_run_id | numbers | select(. > 0)' "$request")
dev_commit=$(jq -er '.development_commit | select(test("^[0-9a-f]{40}$"))' "$request")
dev_artifact=$(jq -er '.development_artifact_id | numbers | select(. > 0)' "$request")
dev_digest=$(jq -er '.development_zip_sha256 | select(test("^[0-9a-f]{64}$"))' "$request")
gh api "repos/$GITHUB_REPOSITORY/actions/runs/$dev_run" |
  jq -e --arg commit "$dev_commit" '
    .head_sha == $commit and .head_branch == "main" and .event == "push" and
    .status == "completed" and .conclusion == "success"
  ' >/dev/null
gh api "repos/$GITHUB_REPOSITORY/actions/artifacts/$dev_artifact" |
  jq -e --argjson run "$dev_run" --arg commit "$dev_commit" --arg digest "sha256:$dev_digest" '
    .name == "v7-traditional-additions-development-stage-and-publish-owner-evidence" and
    .workflow_run.id == $run and .workflow_run.head_sha == $commit and
    .expired == false and .digest == $digest
  ' >/dev/null
