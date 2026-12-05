#!/usr/bin/env bash
# All archive bytes stay on the runner. This script does not publish artifacts.
set -euo pipefail
umask 077

set_id=$1
work=$2
mkdir -p "$work"
download() {
  local run=$1 name=$2 out=$3 pinned_digest=${4:-}
  local manifest artifact id digest expected archive
  manifest=$(gh api --paginate "repos/$GITHUB_REPOSITORY/actions/runs/$run/artifacts?per_page=100")
  artifact=$(jq -sce --arg n "$name" '[.[].artifacts[] | select(.name==$n and .expired==false)] | if length==1 then .[0] else error("artifact identity") end' <<< "$manifest")
  id=$(jq -er '.id | tostring' <<< "$artifact")
  digest=$(jq -er '.digest | select(test("^sha256:[0-9a-f]{64}$"))' <<< "$artifact")
  if [[ -n "$pinned_digest" ]]; then
    [[ "$digest" == "$pinned_digest" ]]
  fi
  expected=${digest#sha256:}
  archive="$work/download.zip"
  gh api "repos/$GITHUB_REPOSITORY/actions/artifacts/$id/zip" > "$archive"
  [[ "$(sha256sum "$archive" | cut -d ' ' -f 1)" == "$expected" ]]
  python - "$archive" "$out" <<'PY'
from pathlib import Path
import sys
import zipfile

archive, output = map(Path, sys.argv[1:])
output.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(archive) as value:
    value.extractall(output)
for child in output.rglob('*'):
    child.chmod(0o700 if child.is_dir() else 0o600)
PY
  rm "$archive"
}

v6_origin=results/v6-rebuild/v6-environment-origin.json
v6_run=$(jq -er '.environment_run_id' "$v6_origin")
v6_digest=$(jq -er --arg name "v6-environment-$set_id" '.artifacts[] | select(.name==$name) | .digest' "$v6_origin")
download "$v6_run" "v6-environment-$set_id" "$work/v6/$set_id" "$v6_digest"

if [[ "$set_id" =~ ^(fra|powered-cube|mh3|ktk|hbg|pio)$ ]]; then
  row=$(jq -ce --arg id "$set_id" '.sets[] | select(.set_id==$id)' research/v6-traditional-source-pins.json)
  download "$(jq -er .run_id <<< "$row")" "$(jq -er .artifact_name <<< "$row")" "$work/original"
fi
if [[ "$set_id" =~ ^(ecl|tla|tmt)$ ]]; then
  row=$(jq -ce --arg id "$set_id" '.[$id]' research/v7-traditional-new-archive-pins.json)
  archive="$work/new-traditional.csv.gz"
  curl --fail --silent --show-error --location --retry 3 --max-time 120 --output "$archive" "$(jq -er .url <<< "$row")"
  [[ "$(wc -c < "$archive")" == "$(jq -er .compressed_bytes <<< "$row")" ]]
  [[ "$(sha256sum "$archive" | cut -d ' ' -f 1)" == "$(jq -er .sha256 <<< "$row")" ]]
fi

if [[ ! "$set_id" =~ ^(hbg|pio)$ ]]; then
  refit_run=47154526208
  if [[ "$set_id" =~ ^(mom|dmu|otj)$ ]]; then
    refit_run=47277410253
  fi
  download "$refit_run" "pool-aware-v7-joint-shipped-refit-$set_id" "$work/shipped"
fi

download 46160457273 pool-aware-rarity-card-snapshot "$work/rarity" sha256:c455bc6793b3058a7b3dc03fae41b5dd378ad74dddb8360b6b4cd9163201af93
if [[ "$set_id" =~ ^(woe|bro|dmu|hbg|mom|neo|one|snc)$ ]]; then
  download 46028685209 "pool-aware-recovery-report-$set_id" "$work/prior"
else
  download 45942026287 "pool-aware-expansion-report-$set_id" "$work/prior"
fi
