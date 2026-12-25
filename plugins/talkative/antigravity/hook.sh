#!/bin/sh
# Tells starter.ts what Antigravity tells its hooks, and gives back its answer.
# The variable is inherited: an Antigravity that the agent runs in a linked session has these hooks too, and is no
# session of the owner. Only the one the starter runs is the parent of this script.
dir=$TALKATIVE_ANTIGRAVITY
if [ -z "$dir" ] || [ "$PPID" != "$(cat "$dir/pid" 2>/dev/null)" ]; then
  cat >/dev/null
  echo '{}'
  exit 0
fi
cat >"$dir/new-$$"
mv "$dir/new-$$" "$dir/ask-$$"
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30; do
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    # by its new name it is known to be read
    if mv "$dir/answer-$$" "$dir/read-$$" 2>/dev/null; then
      cat "$dir/read-$$"
      rm -f "$dir/read-$$"
      exit 0
    fi
    sleep 0.01
  done
done
rm -f "$dir/ask-$$"
echo '{}'
