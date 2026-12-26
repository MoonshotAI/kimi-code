#!/bin/bash
dir=$1
while true; do
  if [ -f "$dir/cmd.txt" ]; then
    sleep 0.01
    read -r x1 y1 x2 y2 n < "$dir/cmd.txt" || true
    rm -f "$dir/cmd.txt"
    if [ "$x1" != -1 ]; then xdotool mousemove "$x1" "$y1"; sleep 0.04; xdotool click 1; sleep 0.06; xdotool mousemove "$x2" "$y2"; fi
    for ((i = 0; i < n; i++)); do
      k=$(printf "\\x$(printf %x $((97 + i % 26)))")
      xdotool key "$k"
      sleep 0.03
    done
    echo done > "$dir/done.txt"
  fi
  sleep 0.01
done
