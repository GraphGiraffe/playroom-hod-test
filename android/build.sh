#!/usr/bin/env bash
set -euo pipefail
umask 077
pass=$(realpath "${1:?Supply unlock file path}")
cd "$(dirname "$(realpath "$0")")"
: "${JAVA_HOME:?Set JAVA_HOME to a JDK 21 installation}"
: "${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK directory}"
export PATH="$JAVA_HOME/bin:$PATH"
keydir=$(mktemp -d)
trap 'rm -rf -- "$keydir"' EXIT
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass file:"$pass" -in "${HOD_SIGNING_ARCHIVE:-signing/release.enc}" | tar -xf - -C "$keydir"
export HOD_SIGNING_STORE="$keydir/hod.p12" HOD_SIGNING_PASSWORD_FILE="$keydir/hod.password"
gradle --no-daemon :app:assembleRelease
verify(){ "$ANDROID_HOME/build-tools/35.0.1/apksigner" verify --print-certs "$1" | sed -n '/certificate SHA-256 digest:/p'; }
apk=app/build/outputs/apk/release/app-release.apk
actual=$(verify "$apk"); expected='Signer #1 certificate SHA-256 digest: e9d3c9d2181cf0caadd14e1390497c6a5f787a43a6c252fa614934d7a2e84165'
[[ -n "$actual" && "$actual" == "$expected" ]]
echo "$actual"
echo "$apk"
