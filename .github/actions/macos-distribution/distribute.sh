#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() { echo "macos-distribution: $*" >&2; exit 1; }
[[ "$(uname -s)" == Darwin ]] || fail "Use a macOS runner."
[[ "$TEAM_ID" =~ ^[A-Z0-9]{10}$ ]] || fail "Expected a Developer Team ID."
[[ "$IDENTIFIER" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]] || fail "Expected a signing identifier."
: "${CERTIFICATE:?Missing certificate}" "${CERTIFICATE_PASSWORD:?Missing certificate password}"
: "${APPLE_ID:?Missing Apple Account email}" "${NOTARY_PASSWORD:?Missing notarization password}"

mkdir -p "$(dirname "$OUTPUT")"
output="$(cd "$(dirname "$OUTPUT")" && pwd)/$(basename "$OUTPUT")"
[[ ! -e "$output" ]] || fail "Output already exists."
scratch="$(mktemp -d "$(dirname "$output")/.macos-signing.XXXXXX")"
keychain="$scratch/signing.keychain-db"
old_keychains=()
while IFS= read -r item; do
  [[ "$item" =~ \"([^\"]+)\" ]] && old_keychains+=("${BASH_REMATCH[1]}")
done < <(security list-keychains -d user)
cleanup() {
  security list-keychains -d user -s "${old_keychains[@]}" >/dev/null 2>&1 || true
  security delete-keychain "$keychain" >/dev/null 2>&1 || true
  rm -rf -- "$scratch"
}
trap cleanup EXIT
keychain_password="$(openssl rand -hex 32)"
printf '%s' "$CERTIFICATE" | base64 --decode > "$scratch/identity.p12"
unset CERTIFICATE
security create-keychain -p "$keychain_password" "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security list-keychains -d user -s "$keychain" "${old_keychains[@]}"
security import "$scratch/identity.p12" -k "$keychain" -P "$CERTIFICATE_PASSWORD" -T /usr/bin/codesign
unset CERTIFICATE_PASSWORD
rm "$scratch/identity.p12"
curl --fail --silent --show-error --location https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer -o "$scratch/issuer.cer"
security verify-cert -c "$scratch/issuer.cer" -p basic
security add-certificates -k "$keychain" "$scratch/issuer.cer"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" "$keychain" >/dev/null
unset keychain_password
identity="$(security find-identity -v -p codesigning "$keychain" |
  awk -v suffix="($TEAM_ID)\"" '/"Developer ID Application: / && index($0, suffix) {print $2}' | sort -u)"
[[ "$identity" =~ ^[[:xdigit:]]{40}$ ]] || fail "Expected one Developer ID Application identity for $TEAM_ID."
requirement="anchor apple generic and certificate leaf[subject.OU] = \"$TEAM_ID\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
archive="$scratch/$(basename "$output")"

if [[ -d "$PAYLOAD" && "$PAYLOAD" == *.app && "$output" == *.dmg ]]; then
  mkdir "$scratch/image"
  app="$scratch/image/$(basename "$PAYLOAD")"
  ditto "$PAYLOAD" "$app"
  [[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist")" == "$IDENTIFIER" ]] ||
    fail "App bundle ID differs from the requested identifier."
  signer="$(cd "$(dirname "${ELECTRON_SIGNER:?Provide the installed @electron/osx-sign entry point}")" && pwd)/$(basename "$ELECTRON_SIGNER")"
  cert_args=("$app" "$identity" "$keychain" "$signer")
  env -u APPLE_ID -u NOTARY_PASSWORD node --input-type=module - "${cert_args[@]}" <<'JS'
import { pathToFileURL } from "node:url";
const [app, identity, keychain, signer] = process.argv.slice(2);
const { sign } = await import(pathToFileURL(signer));
await sign({ app, identity, keychain, preAutoEntitlements: false, preEmbedProvisioningProfile: false, batchCodesignCalls: true });
JS
  codesign --verify --deep --strict "$app"
  codesign --verify --test-requirement "=$requirement and identifier \"$IDENTIFIER\"" "$app"
  ln -s /Applications "$scratch/image/Applications"
  hdiutil create -srcfolder "$scratch/image" -volname "${IDENTIFIER##*.}" -fs HFS+ -format UDZO "$archive"
  codesign --sign "$identity" --keychain "$keychain" --timestamp --identifier "$IDENTIFIER.disk-image" "$archive"
  codesign --verify --strict --test-requirement "=$requirement" "$archive"
elif [[ -f "$PAYLOAD" && -x "$PAYLOAD" && "$output" == *.zip ]]; then
  file -b "$PAYLOAD" | grep -q '^Mach-O' || fail "Expected a compiled Mach-O executable."
  executable="$scratch/$(basename "$PAYLOAD")"
  ditto "$PAYLOAD" "$executable"
  codesign --force --sign "$identity" --keychain "$keychain" --timestamp --options runtime --identifier "$IDENTIFIER" "$executable"
  codesign --verify --strict --test-requirement "=$requirement and identifier \"$IDENTIFIER\"" "$executable"
  (cd "$scratch" && /usr/bin/zip -q "$archive" "$(basename "$executable")")
else
  fail "Use an Electron .app with .dmg output or a standalone executable with .zip output."
fi

submitted="$(xcrun notarytool submit "$archive" --apple-id "$APPLE_ID" --password "$NOTARY_PASSWORD" --team-id "$TEAM_ID" --output-format json)"
printf '%s\n' "$submitted"
submission="$(printf '%s\n' "$submitted" | plutil -extract id raw -o - -)"
result="$(xcrun notarytool wait "$submission" --apple-id "$APPLE_ID" --password "$NOTARY_PASSWORD" --team-id "$TEAM_ID" --timeout 50m --output-format json)"
printf '%s\n' "$result"
status="$(printf '%s\n' "$result" | plutil -extract status raw -o - -)"
[[ "$status" == Accepted ]] || fail "Apple returned $status for submission $submission."

if [[ "$archive" == *.dmg ]]; then
  xcrun stapler staple "$archive"
  xcrun stapler validate "$archive"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$archive"
fi
ln "$archive" "$output"
echo "Verified macOS distribution: $output"
