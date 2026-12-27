#!/bin/sh
# Claude Code's ordinary hooks, beside the module: what it asks, its permission mode and its background work. Where
# an organization manages Claude Code, a module that the user installed does not hear these; ordinary hooks do.
#   hook.sh ask    waits for the phone's answer while the dialog is open at the desk, and prints it
#   hook.sh tell   only passes the event on
# The event is on standard input. Without Talkative, or in a session it does not know, this says nothing, and
# Claude Code goes on as if it were not there.
home=${TALKATIVE_HOME:-$HOME/.talkative}
[ "${TALKATIVE_LIVE:-}" != off ] && [ -r "$home/live.json" ] && command -v curl >/dev/null || exit 0
event=$(cat)
from() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" "$home/live.json"; }

# the dialog is open at the desk meanwhile, but not that of a subagent: it opens when this has ended
case $event in *'"agent_id":"'*) most=15 ;; *) most=60 ;; esac
lost=0
again=
while [ "$lost" -lt "$most" ]; do
  url=$(from url)
  # the token stays on this machine, and out of the list of processes
  case $url in http://127.0.0.1:*) ;; *) exit 0 ;; esac
  reply=$(printf '%s' "$event" | curl -q -s --noproxy '*' --connect-timeout 2 -w '\n%{http_code}' -K /dev/fd/3 --data-binary @- "$url/v1/claude$again" 3<<EOF
header = "Authorization: Bearer $(from token)"
header = "Content-Type: application/json"
EOF
  )
  failed=$?
  case $(printf '%s' "$reply" | tail -n 1) in
    200) printf '%s\n' "$reply" | sed '$d'; exit 0 ;;
    # it has restarted, and the session has not reported to it again yet
    404) [ "$lost" -gt 0 ] || exit 0 ;;
    # 7: nobody is there. From the start, that is no reason to wait
    000) [ "$failed" != 7 ] || [ "$lost" -gt 0 ] || exit 0 ;;
    *) exit 0 ;;
  esac
  [ "$1" = ask ] || exit 0
  lost=$((lost + 1))
  # it may have been answered at the desk meanwhile
  again='?again=1'
  sleep 2
done
