#!/bin/bash
# Sourced by the E2E scripts. Prints the Bun version that package.json's
# "packageManager" field pins (e.g. "bun@1.4.5" -> "1.4.5"), the same field
# the CI workflow's setup-bun steps read via `bun-version-file`.

read_bun_version() {
    local package_json="$1"
    local version

    if [ ! -f "$package_json" ]; then
        echo "Error: $package_json not found" >&2
        return 1
    fi

    version=$(sed -n 's/.*"packageManager"[[:space:]]*:[[:space:]]*"bun@\([^"+]*\).*/\1/p' "$package_json" | head -n 1)

    if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+ ]]; then
        echo "Error: could not read a Bun version from the \"packageManager\" field of $package_json (expected \"bun@<version>\")" >&2
        return 1
    fi

    echo "$version"
}
