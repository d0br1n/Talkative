#!/bin/sh
# What Qwen Code asks its hooks in a session that `qwen` beside this file has linked to Talkative.
# bridge.ts reads what this tells it, and leaves the answers in files that carry the session's id.
event=$1
# The Qwen Code that asks. The variable below is inherited: one that the agent runs in here asks too, perhaps on this
# very conversation. It gets no answers, and bridge.ts leaves out what it tells.
from=$2
dir=$TALKATIVE_QWEN
in=$(cat)
[ -d "$dir" ] || exit 0
# a stop is taken back by bridge.ts: one it left when it died would hold for ever
if helper=$(cat "$dir/pid" 2>/dev/null); then kill -0 "$helper" 2>/dev/null || exit 0; fi
id=${in#*'"session_id":"'}
id=${id%%'"'*}
own=
{ read -r own <"$dir/own-$id"; } 2>/dev/null
[ -n "$from" ] && [ "$own" = "$from" ] && mine=1 || mine=
# a subagent's step says whose it is, before anything that comes from a tool. Only a step is looked at: in a long event
# without a tool, bash would look for a minute
agent=
case $event in
  PreToolUse | PostToolBatch)
    agent=${in%%'"tool_'*}
    case $agent in
      *'"agent_id":"'*)
        agent=${agent#*'"agent_id":"'}
        agent=${agent%%'"'*} ;;
      *) agent= ;;
    esac ;;
esac

tell() { printf '{"from":%s,"h":%s}\n' "${from:-0}" "$1" >>"$dir/hooks.jsonl"; }

# Qwen Code has no other way to end a turn from outside: this ends it at the next step
stopped() {
  [ -z "$mine" ] || [ ! -e "$dir/stop-$id" ] || printf '{"continue":false,"stopReason":"Stopped from the phone."}\n'
}

case $event in
  PreToolUse)
    # nothing else tells what a subagent runs, and a stop has to end that too
    if [ -n "$agent" ]; then case $in in *'"tool_name":"run_shell_command"'*) tell "$in" ;; esac; fi
    stopped ;;
  PostToolBatch)
    if [ -n "$agent" ]; then
      tell "{\"hook_event_name\":\"$event\",\"session_id\":\"$id\",\"agent_id\":\"$agent\"}"
    # words wait for this moment: bridge.ts hands them over, and Qwen Code looks for them twice a second
    elif [ -n "$mine" ] && [ -e "$dir/held-$id" ]; then
      tell "$in"
      for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
        [ -e "$dir/held-$id" ] || break
        sleep 0.1
      done
    fi
    stopped ;;
  PostToolUse)
    # the answer the owner gave on the phone, in the place of the empty one: for this question alone
    call=${in##*'"tool_call_id":"'}
    answer=$dir/answer-$(printf %s "${call%%'"'*}" | tr -c 'A-Za-z0-9_-' _)-$id
    if [ -n "$mine" ] && [ -e "$answer" ]; then
      cat "$answer"
      rm -f "$answer"
    fi ;;
  UserPromptSubmit)
    [ -n "$mine" ] || exit 0
    # the owner may have just taken these words back: bridge.ts knows, and answers at once
    rm -f "$dir/judged-$id"
    tell "$in"
    for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
      [ -e "$dir/own-$id" ] || break
      if [ -e "$dir/judged-$id" ]; then
        cat "$dir/judged-$id"
        break
      fi
      sleep 0.05
    done ;;
  *) tell "$in" ;;
esac
exit 0
