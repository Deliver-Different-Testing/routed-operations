#!/bin/sh
# Prints the xUnit runner arguments that pick the backend tests worth running.
# On a merge request, a change confined to Core/Application/Services/<Feature>/
# (or tests/RoutedOperations.Tests/Services/<Feature>/) runs only that feature's
# test namespace. Any other changed file, or no diff base, runs everything.
# Branch pipelines (develop, master) always run everything.
set -eu

BASE="${CI_MERGE_REQUEST_DIFF_BASE_SHA:-}"
if [ -z "$BASE" ] || { ! git cat-file -e "$BASE^{commit}" 2>/dev/null && ! git fetch --quiet --depth=1 origin "$BASE" 2>/dev/null; }; then
  exit 0
fi

CHANGED=$(git diff --name-only "$BASE" HEAD)
FEATURES=""
for f in $CHANGED; do
  case "$f" in
    Core/Application/Services/*/*|tests/RoutedOperations.Tests/Services/*/*)
      feature=$(echo "$f" | sed -E 's#^(Core/Application|tests/RoutedOperations\.Tests)/Services/([^/]+)/.*#\2#')
      FEATURES="$FEATURES $feature"
      ;;
    *.md|docs/*|RoutedOperations.Client/*|wwwroot/*)
      ;;
    *)
      exit 0
      ;;
  esac
done

ARGS=""
for feature in $(echo "$FEATURES" | tr ' ' '\n' | sort -u); do
  ARGS="$ARGS -namespace RoutedOperations.Tests.Services.$feature"
done
echo "$ARGS"
