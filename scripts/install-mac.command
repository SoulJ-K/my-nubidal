#!/bin/bash
# Local installer only: no downloads, launches, data changes, or security changes.
set -euo pipefail

fail() { printf '%s\n' "설치를 중단했습니다: $*" >&2; exit 1; }
mode="${1:---check}"
case "$mode" in --check|--install) ;; *) fail '사용법: bash install-mac.command [--check|--install] [--destination /절대/폴더]';; esac
if [ "$#" -gt 0 ]; then shift; fi
destination="$HOME/Applications"
if [ "$#" -gt 0 ]; then
  [ "$#" -eq 2 ] && [ "$1" = '--destination' ] || fail '지원하지 않는 옵션입니다.'
  destination="$2"
fi
case "$destination" in /*) ;; *) fail '설치 폴더는 절대 경로여야 합니다.';; esac
[ "$(/usr/bin/uname -s)" = Darwin ] || fail 'macOS 전용입니다.'
[ "$(/usr/sbin/sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ] || fail 'M칩 Mac 전용입니다. Intel용 파일을 대신 설치하지 마세요.'
os_version="$(/usr/bin/sw_vers -productVersion)"
[ "${os_version%%.*}" -ge 26 ] || fail '이 체험판은 macOS 26 이상이 필요합니다. 운영체제를 자동 업데이트하지 않습니다.'
script_directory="$(cd -- "$(dirname -- "$0")" && pwd -P)"
source_app="$script_directory/누비달.app"
target="$destination/누비달.app"
[ -d "$source_app" ] && [ ! -L "$source_app" ] || fail '압축을 푼 설치 폴더 안에서 실행해 주세요. 누비달.app이 없습니다.'
identifier="$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$source_app/Contents/Info.plist")"
[ "$identifier" = 'io.github.soulj-k.nubidal' ] || fail '전달용 누비달 앱이 아닙니다. 개인용 앱을 설치하지 않습니다.'
/usr/bin/codesign --verify --deep --strict "$source_app" || fail '앱 파일 검증에 실패했습니다. 다시 내려받아 주세요.'
[ ! -e "$target" ] && [ ! -L "$target" ] || fail '설치 위치에 누비달.app이 이미 있습니다. 기존 앱·펫 자료는 덮어쓰지 않았습니다. 업데이트 절차는 별도 확인이 필요합니다.'
if [ "$destination" = "$HOME/Applications" ]; then
  [ ! -e '/Applications/누비달.app' ] && [ ! -L '/Applications/누비달.app' ] || fail '공용 응용 프로그램 폴더에 누비달이 있습니다. 기존 앱은 그대로 두고 설치를 중단합니다.'
fi
[ ! -L "$destination" ] || fail '설치 폴더가 다른 위치로 연결되어 있습니다. 실제 폴더를 직접 지정해 주세요.'
printf '%s\n' '검사 통과: M칩 · macOS 26 이상 · 전달용 앱 식별값 · 파일 서명 · 기존 앱 없음'
if [ "$mode" = '--check' ]; then
  printf '%s\n' '아직 설치하거나 실행하지 않았습니다. --install을 지정하면 앱만 복사합니다.'
  exit 0
fi
/bin/mkdir -p "$destination"
# Reserve the exact app path exclusively. Never merge into an existing app.
/bin/mkdir "$target" || fail '다른 설치가 먼저 시작되었습니다. 덮어쓰지 않습니다.'
if ! /usr/bin/ditto "$source_app" "$target" || ! /usr/bin/codesign --verify --deep --strict "$target"; then
  fail '복사가 끝나지 않았습니다. 이번에 만든 앱 폴더는 실행하지 마세요. 기존 펫 자료는 변경하지 않았습니다.'
fi
printf '%s\n' "앱 복사 완료: $target" '앱은 아직 실행하지 않았습니다. Finder에서 누비달.app을 열어 새 알을 확인해 주세요.' 'Apple 공증 전 체험판입니다. 첫 실행이 차단되면 INSTALL.md의 안내를 확인해 주세요.'
