#!/bin/sh
# Antigravity runs this with its state as JSON whenever that changes, for a title of the window. It prints none, and
# then the window keeps the one it has, unless the owner has a script for it: that one gets the same, and its say.
dir=$1
[ -d "$dir" ] || exit 0
state=$(cat)
# first of all: the owner's script may take its time, and Antigravity ends it when the state changes meanwhile
printf '%s' "$state" >"$dir/state-$$" && mv "$dir/state-$$" "$dir/title"
[ -z "$TALKATIVE_TITLE" ] || printf '%s' "$state" | sh -c "$TALKATIVE_TITLE"
