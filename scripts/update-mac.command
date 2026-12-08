#!/bin/bash
# Uses the signed release's bundled runtime. No Node installation or download.
set -euo pipefail
update_directory="$(cd -- "$(dirname -- "$0")" && pwd -P)"
update_app="$update_directory/누비달.app"
update_status=0
if [ "$(/usr/sbin/sysctl -n hw.optional.arm64 2>/dev/null || true)" != 1 ] || [ "$(/usr/bin/sw_vers -productVersion | /usr/bin/cut -d . -f 1)" -lt 26 ]; then
  printf '%s\n' 'M칩 Mac·macOS 26 이상에서 사용할 수 있습니다.'
  update_status=1
elif ! /usr/bin/codesign --verify --deep --strict "$update_app"; then
  printf '%s\n' '앱 파일 검증에 실패했습니다. 공식 배포 파일을 다시 받아 주세요.'
  update_status=1
elif [ "$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$update_app/Contents/Info.plist")" != 'io.github.soulj-k.nubidal' ]; then
  printf '%s\n' '공개 배포용 누비달이 아닙니다. 기존 앱은 교체하지 않았습니다.'
  update_status=1
else
  ELECTRON_RUN_AS_NODE=1 "$update_app/Contents/MacOS/Nubidal" "$update_app/Contents/Resources/app/scripts/update-mac.cjs" "$@" || update_status=$?
fi
if [ "$#" -eq 0 ] && [ -t 0 ]; then
  printf '\n%s' 'Return을 누르면 이 안내를 마칩니다: '
  read -r update_finish || true
fi
exit "$update_status"
