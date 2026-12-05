#!/usr/bin/env bash
set -euo pipefail
umask 077
root=$1
mkdir -p "$root"
pin=research/v7-traditional-addition-artifacts.json
run=$(jq -er .run_id "$pin")
commit=$(jq -er .commit "$pin")
revision=$(jq -r '.display_revision != null' "$pin")
if [[ "$revision" == true ]]; then
  run=$(jq -er .display_revision.run_id "$pin")
  commit=$(jq -er .display_revision.commit "$pin")
fi
gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run" |
  jq -e --arg commit "$commit" '.head_sha==$commit and .status=="completed" and .conclusion=="success"' >/dev/null
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if [[ "$revision" == true ]]; then
  id=$(jq -er .display_revision.artifact_id "$pin")
  digest=$(jq -er .display_revision.sha256 "$pin")
  gh api "repos/$GITHUB_REPOSITORY/actions/artifacts/$id/zip" > "$work/owner.zip"
  [[ "$(sha256sum "$work/owner.zip" | cut -d ' ' -f 1)" == "$digest" ]]
fi
for set_id in ecl ktk mh3 tla tmt; do
  if [[ "$revision" == true ]]; then
    unzip -p "$work/owner.zip" "candidate-$set_id.sealed" > "$work/bundle.sealed"
  else
    id=$(jq -er --arg set "$set_id" '.artifacts[$set].id' "$pin")
    digest=$(jq -er --arg set "$set_id" '.artifacts[$set].sha256' "$pin")
    gh api "repos/$GITHUB_REPOSITORY/actions/artifacts/$id/zip" > "$work/owner.zip"
    [[ "$(sha256sum "$work/owner.zip" | cut -d ' ' -f 1)" == "$digest" ]]
    unzip -p "$work/owner.zip" candidate.sealed > "$work/bundle.sealed"
  fi
  node scripts/v7-corpus-scores-seal.mjs open "$work/bundle.sealed" "$work/bundle.tgz" >/dev/null
  python - "$work/bundle.tgz" "$root/$set_id" <<'PY'
import sys
import tarfile
from pathlib import Path

bundle, target = map(Path, sys.argv[1:])
expected = {"manifest.json", "puzzles.jsonl.gz", "trophies.jsonl.gz"}
with tarfile.open(bundle, "r:gz") as archive:
    members = archive.getmembers()
    if len(members) != len(expected) or {m.name for m in members} != expected or not all(m.isfile() for m in members):
        raise SystemExit("Unexpected sealed bundle contents")
    target.mkdir()
    for member in members:
        (target / member.name).write_bytes(archive.extractfile(member).read())
PY
  rm "$work/bundle.tgz"
done
