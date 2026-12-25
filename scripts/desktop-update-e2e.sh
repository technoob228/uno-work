#!/usr/bin/env bash
# Packs the built app as three versions and runs desktop-update-e2e.mjs over
# them. After `bun run build:desktop`, on a throwaway GitHub macOS machine only:
# it adds a certificate to the system keychain and replaces the installed app.
#
#   scripts/desktop-update-e2e.sh pack   # the certificate and the three zips
#   scripts/desktop-update-e2e.sh run    # the updates
#
# The certificate is made on the spot: Squirrel only wants all the versions to
# have the same one. The app is packed once; the other two differ from it by the
# version alone.
set -euo pipefail

[[ "$(uname)" == Darwin && "${GITHUB_ACTIONS:-}" == true ]] || {
  echo "Runs only on a GitHub macOS machine." >&2
  exit 1
}
cd "$(dirname "$0")/.."
work="${RUNNER_TEMP:?}/desktop-update-e2e"
port=38900
name="Uno Update E2E"

certificate() {
  cat > "$work/cert.cnf" <<'CNF'
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = Uno Update E2E
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
CNF
  /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 2 -config "$work/cert.cnf" \
    -keyout "$work/key.pem" -out "$work/cert.pem"
  /usr/bin/openssl pkcs12 -export -inkey "$work/key.pem" -in "$work/cert.pem" \
    -out "$work/cert.p12" -passout pass:e2e
  local keychain="$work/e2e.keychain-db"
  security create-keychain -p e2e "$keychain"
  security set-keychain-settings -t 7200 "$keychain"
  security unlock-keychain -p e2e "$keychain"
  security import "$work/cert.p12" -k "$keychain" -P e2e -T /usr/bin/codesign
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k e2e "$keychain" > /dev/null
  security list-keychains -d user -s "$keychain" login.keychain
  sudo security add-trusted-cert -d -r trustRoot -p codeSign \
    -k /Library/Keychains/System.keychain "$work/cert.pem"
  security find-identity -v -p codesigning
}

sign_and_zip() { # <folder with the app> <version>
  local app="$1/Uno Work.app"
  codesign --force --deep --options runtime --timestamp=none --sign "$name" \
    --entitlements apps/desktop/resources/entitlements.mac.plist "$app"
  codesign --verify --deep --strict "$app"
  codesign -d -r- "$app" 2>&1 | grep designated
  ditto -c -k --keepParent "$app" "$work/builds/$2.zip"
}

pack() {
  rm -rf "$work"
  mkdir -p "$work/builds" "$work/0.0.900"
  certificate
  # With GITHUB_REPOSITORY the app would look at the GitHub releases, not at the local feed.
  env -u GITHUB_REPOSITORY node scripts/build-desktop-artifact.ts --platform mac --target zip \
    --arch arm64 --build-version 0.0.900 --skip-build --mock-updates \
    --mock-update-server-port "$port" --output-dir "$work/out"
  ditto -x -k "$work/out/Uno-Work.zip" "$work/0.0.900"
  local version app
  for version in 0.0.901 0.0.902; do
    mkdir "$work/$version"
    cp -cR "$work/0.0.900/Uno Work.app" "$work/$version/"
    app="$work/$version/Uno Work.app"
    /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $version" \
      -c "Set :CFBundleVersion $version" "$app/Contents/Info.plist"
    # The same length, so the archive stays whole.
    LC_ALL=C sed -i '' "s/0\\.0\\.900/$version/g" "$app/Contents/Resources/app.asar"
  done
  for version in 0.0.900 0.0.901 0.0.902; do sign_and_zip "$work/$version" "$version" & done
  wait
  for version in 0.0.900 0.0.901 0.0.902; do
    unzip -tq "$work/builds/$version.zip"
    rm -rf "${work:?}/$version"
  done
  ls -la "$work/builds"
  touch "$work/packed"
}

case "${1:-}" in
  pack) pack ;;
  run) exec node scripts/desktop-update-e2e.mjs "$work/builds" "$port" ;;
  *) echo "pack or run" >&2; exit 1 ;;
esac
