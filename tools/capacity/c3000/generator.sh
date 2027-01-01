#!/usr/bin/env bash
# Run one generator from a separate Linux/WSL machine. No SSH settings changed.
set -euo pipefail
umask 077
dir="${1:-}"
shard="${2:-}"
[[ "$dir" =~ ^/tmp/c3000-[A-Za-z0-9]{6}$ && "$shard" =~ ^([0-9]|[12][0-9]|3[01])$ ]] || exit 1
read -r -p 'SSH alias for the isolated lab (configured key required): ' lab
[[ "$lab" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]*$ ]] || exit 1
folder=$(mktemp -d)
tunnel=
cleanup() {
  if [[ -n "$tunnel" ]]; then kill "$tunnel" 2>/dev/null || true; fi
  rm -f -- "$folder/packet.json"
  rmdir "$folder"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
ssh_opts=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ForwardAgent=no -o ConnectTimeout=8)
scp -q "${ssh_opts[@]}" "$lab:$dir/worker-$shard.json" "$folder/packet.json"
ssh "${ssh_opts[@]}" -o ExitOnForwardFailure=yes -N -T -L 127.0.0.1:4612:127.0.0.1:4612 "$lab" &
tunnel=$!
for attempt in {1..20}; do
  kill -0 "$tunnel"
  if curl --noproxy '*' -fsS --max-time 1 http://127.0.0.1:4612/health/live >/dev/null 2>&1; then break; fi
  sleep 0.5
done
kill -0 "$tunnel"
output="$HOME/${dir##*/}-worker-$shard.json"
[[ ! -e "$output" ]] || exit 1
echo "Report: $output"
node tools/capacity/c3000/index.mjs worker "$folder/packet.json" auto "$output"
