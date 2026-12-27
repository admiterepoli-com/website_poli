#!/usr/bin/env bash
payload="$(cat)"
cmd="$(jq -r '.tool_input.command // empty' <<<"$payload")"
cwd="$(jq -r '.cwd // empty' <<<"$payload")"
command_start='(^|[;&|(])[[:space:]]*'
protected='main|master|typescript-port'

ask() {
  jq -n --arg reason "$1" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: $reason}}'
  exit 0
}

pr_base() {
  local args=("$@") view=(gh pr view)
  local i=0 target=""
  while [ $i -lt ${#args[@]} ]; do
    case "${args[$i]}" in
      -R|--repo) view+=(--repo "${args[$((i + 1))]}"); i=$((i + 2)) ;;
      --repo=*) view+=("${args[$i]}"); i=$((i + 1)) ;;
      -t|--subject|-b|--body|-F|--body-file|-A|--author-email|--match-head-commit) i=$((i + 2)) ;;
      -*) i=$((i + 1)) ;;
      *) [ -z "$target" ] && target="${args[$i]}"; i=$((i + 1)) ;;
    esac
  done
  [ -n "$target" ] && view+=("$target")
  (cd "${cwd:-.}" && "${view[@]}" --json baseRefName -q .baseRefName 2>/dev/null)
}

if grep -Eq "${command_start}git[[:space:]]+push[^;&|]*[[:space:]:](refs/heads/)?(${protected})([[:space:];&|]|\$)" <<<"$cmd"; then
  ask "Pushing to main needs the human's yes. Approve only if you asked for this push."
fi
if grep -Eq "pulls/[0-9]+/merge" <<<"$cmd"; then
  ask "Merging a PR through the API needs the human's yes. Approve only if you asked for this merge."
fi
while IFS= read -r merge; do
  [ -n "$merge" ] || continue
  read -ra words <<<"${merge#*merge}"
  base="$(pr_base "${words[@]}")"
  if [ -z "$base" ] || grep -Eqx "$protected" <<<"$base"; then
    ask "Merging into ${base:-a branch that could not be looked up} needs the human's yes. Approve only if you asked for this merge."
  fi
done < <(grep -oE "${command_start}gh[[:space:]]+pr[[:space:]]+merge([[:space:]]+[^;&|)]*)?" <<<"$cmd")
exit 0
