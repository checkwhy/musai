for entry in entries/*.txt; do
  grep -q '^entry: ' "$entry" || exit 1
done
