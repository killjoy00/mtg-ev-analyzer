#!/usr/bin/env bash
# Install a CPU-only, local-only renderer in the current Python environment.
set -euo pipefail
root=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
python -m pip install --only-binary=:all: --index-url https://download.pytorch.org/whl/cpu   --extra-index-url https://pypi.org/simple 'torch==2.6.0+cpu' 'torchaudio==2.6.0+cpu'
python -m pip install --only-binary=:all: -r "$root/requirements-nano.txt"
archive() {
  local project=$1 rev=$2 digest=$3 path=$4
  curl --proto '=https' --proto-redir '=https' --max-time 120 --fail --location --silent --show-error     "https://codeload.github.com/resemble-ai/$project/tar.gz/$rev" --output "$tmp/$path.tar.gz"
  (cd "$tmp" && printf '%s  %s\n' "$digest" "$path.tar.gz" | sha256sum -c)
  mkdir "$tmp/$path"
  tar -xzf "$tmp/$path.tar.gz" -C "$tmp/$path" --strip-components=1
}
archive chatterbox ab55923c27757c90cfcc407baa57dc25a7d25217   46ee991e5b68f7c8adad6bb68a8f2465b5f8f669e95116e859b34b67ada3a3d6 chatterbox
archive Perth ff1c8ac55a976971245cdd53c18d6131ca00d993   00e89ff833f7efc1a0ae0ca3c5420ae108b9adbed9c0fb7b03750b854d30f149 perth
# Use only the pinned in-process packages; never install hosted inference clients
# or unrelated speech/UI extras declared by the upstream wrapper.
python -m pip install --no-deps "$tmp/chatterbox" "$tmp/perth"
