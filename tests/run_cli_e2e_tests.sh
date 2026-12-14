#!/bin/bash

if ! command -v docker &> /dev/null
then
    echo "Error: docker is not installed" >&2
    exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=read_bun_version.sh
source "$SCRIPT_DIR/read_bun_version.sh"
# Build the test runner image with the Bun version package.json pins.
BUN_VERSION="$(read_bun_version "$SCRIPT_DIR/../package.json")" || exit 1
export BUN_VERSION
echo "Using Bun ${BUN_VERSION} (from package.json's packageManager)"

if [ ! -f docker-compose.yml ]; then
    echo "Error: docker-compose.yml for test environment not found!" >&2
fi

docker compose --profile cli up \
 --exit-code-from cli-test-runner \
 --force-recreate \
 --build
