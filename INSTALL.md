# My Nubidal Mac 설치 안내

> [공식 Mac 체험판 배포 페이지](https://github.com/SoulJ-K/my-nubidal/releases/tag/v0.1.1)의 설치 파일과 검증값을 사용합니다. 파일이 없거나 다운로드·검증에 실패하면 중단하세요. 소스 빌드나 임의의 다른 다운로드로 대체하지 마세요.

My Nubidal은 화면 위에서 함께 자라며 타이머와 할 일을 챙기는 데스크톱 펫입니다. 제품 이름은 **My Nubidal**이며, 현재 설치 파일의 앱 이름은 `누비달.app`입니다.

설치 파일에는 만든 사람의 펫·일정·대화 자료가 없으며, 기존 누비달 자료가 없는 Mac에서 처음 실행하면 새 알을 만듭니다.

**바로가기**

- [설치 조건](#read-section-1)
- [기존 앱·자료가 있는 경우](#read-section-2)
- [AI에게 부탁하기](#read-section-3)
- [직접 설치하기](#read-section-4)
- [AI용 실행 절차](#read-section-5)
- [첫 실행이 차단될 때](#read-section-6)
- [자료와 확인 범위](#read-section-7)
- [배포·검증 범위](#read-section-8)

<a id="read-section-1"></a>
## 설치 조건

### 컴퓨터

- Apple Silicon(M1 이후 M칩) Mac. Intel Mac·Windows용 파일은 제공하지 않습니다.

### 운영체제

- macOS 26 이상을 대상으로 빌드합니다.
- v0.1.1 로컬 검사는 macOS 27.2.1에서 진행했으며 macOS 26과 다른 Mac에서의 첫 설치는 별도 확인이 필요합니다.

### 설치 파일

- `nubidal-0.1.1-macos-arm64.zip`과 `SHA256SUMS.txt`

### 설치 위치

- 기본값은 사용자 홈 폴더의 `Applications/누비달.app`입니다.
- 관리자 암호 없이 앱 파일을 복사합니다.

### 저장 위치

- `~/Library/Application Support/Nubidal/data`. 앱을 다시 열면 같은 펫을 이어갑니다.

### 개발 도구

- 사용자에게 Node.js·npm·Xcode·Git 설치를 요구하지 않습니다.

### AI·계정

- 기본 펫 생활과 알림에는 AI 서비스 가입이나 비밀 인증값이 필요하지 않습니다.
- 기기 내 AI는 어린이부터 지원하는 Mac과 설정에서만 이용합니다.

Apple Developer ID 서명과 Apple 공증(배포 파일을 Apple이 검사하는 절차)을 마치지 않은 체험판입니다. 파일의 임시 서명 검사는 Apple의 배포 승인과 다릅니다. 자동 설치를 도와주는 AI도 첫 실행의 보안 확인과 사용자 권한을 대신 승인하지 않습니다.

<a id="read-section-2"></a>
## 기존 앱·자료가 있는 경우

이 파일은 **첫 설치 전용**이며 자동 업데이트 도구가 아닙니다. 설치 도구는 설치 위치의 기존 앱을 검사하지만 `~/Library/Application Support/Nubidal/data`의 존재는 검사하지 않습니다.

앱만 지우고 자료를 남긴 Mac에서는 실행기가 기존 자료를 읽을 수 있으므로, “설치 도구가 자료까지 자동 차단한다”거나 “언제나 새 알로 시작한다”고 설명하지 않습니다.

아래 직접 설치·AI 설치 모두 앱과 자료를 먼저 확인합니다. 기존 자료가 있으면 삭제·초기화·덮어쓰기를 하지 않고 설치를 멈춰 자료 보존과 갱신 절차를 별도로 확인합니다. 새 코드가 GitHub에 올라가도 기존 설치 앱은 자동으로 바뀌지 않습니다.

<a id="read-section-3"></a>
## AI에게 부탁하기

다음 문장을 AI에게 전달하세요.

> https://github.com/SoulJ-K/my-nubidal 의 README와 INSTALL.md를 읽고 My Nubidal을 내 Mac에 설치해 줘. 내 Mac이 설치 조건에 맞는지 확인하고, 공식 Release의 설치 파일을 검증한 뒤 설치해 줘. 기존 My Nubidal 앱이나 펫 자료가 있으면 덮어쓰거나 지우지 말고 알려줘. 첫 실행의 보안 확인이나 권한 허용은 내가 직접 할게.

설치를 실행할 수 없는 AI는 다음 「직접 설치하기」를 한 단계씩 안내합니다.

<a id="read-section-4"></a>
## 직접 설치하기

1. [공식 Releases](https://github.com/SoulJ-K/my-nubidal/releases)를 엽니다. `v0.1.1`에 설치 파일이 없다면 배포 대기 상태이므로 중단합니다. GitHub가 자동으로 제공하는 `Source code` 압축 파일은 설치 앱이 아닙니다.
2. `nubidal-0.1.1-macos-arm64.zip`을 받아 압축을 풉니다. 같은 Release의 `SHA256SUMS.txt`로 파일 검증을 AI에게 부탁할 수 있습니다.
3. Finder에서 **홈 폴더의 Applications**와 컴퓨터의 응용 프로그램(`/Applications`)에 `누비달.app`이 있는지 확인합니다.

    이어 **이동 → 폴더로 이동**에서 `~/Library/Application Support/Nubidal/data`를 입력해 기존 자료 위치가 있는지도 확인합니다.

    앱이나 자료가 있으면 여기서 멈추고 그대로 보존합니다.

    자료 내용은 공개하거나 AI에게 전송하지 않습니다.

4. 기존 앱·자료가 없음을 확인한 뒤 압축을 푼 폴더의 `누비달.app`을 **홈 폴더 → Applications**에 넣습니다. 폴더가 없으면 만들 수 있습니다. AI는 아래 설치 도구로 앱 복사를 할 수 있지만 자료 존재 확인은 도구 실행 전에 별도로 해야 합니다.
5. 복사한 앱을 엽니다. 화면에 알과 메뉴 막대의 ‘누비달’ 메뉴가 나타나면 첫 실행을 확인한 것입니다. 알을 돌보면 부화 조건에 따라 아기가 등장하며, 몸 색은 12가지 중 하나로 정해집니다.

처음부터 캘린더 연결이나 전체 디스크 접근 권한을 켤 필요는 없습니다. 알림은 앱의 안내를 보고 필요한 때 직접 허용합니다. 캘린더와 휴지통 간식은 각각 별도 선택 기능입니다. 휴지통 간식은 선택한 파일을 영구삭제하므로 설치 확인용으로 사용하지 않습니다.

<a id="read-section-5"></a>
## AI용 실행 절차

이 절은 **사용자가 My Nubidal 설치를 요청했을 때** 적용합니다. 저장소 개발·개인 설치본 갱신과 구분합니다.

1. `sysctl -n hw.optional.arm64`가 `1`인지, `sw_vers -productVersion`의 주 버전이 26 이상인지 확인합니다.

    지원하지 않으면 중단합니다.

    Rosetta 아래 `uname -m`만 보고 Intel Mac으로 판정하지 않습니다.

    운영체제를 자동 업데이트하지 않습니다.

2. 설치할 사용자에게 기존 My Nubidal 사용 여부를 확인하고, `~/Applications/누비달.app`, `/Applications/누비달.app`, `~/Library/Application Support/Nubidal/data`의 존재를 읽기 전용으로 확인합니다.

    파일·폴더·심볼릭 링크가 있거나 존재 여부를 확실히 확인하지 못하면 보존하고 중단합니다.

    자료 내용을 열거나 전송하지 않습니다.

    **자료 위치 확인은 이 안내의 별도 절차이며 설치 도구 자체에는 없습니다.** 이번 도구는 첫 설치 전용입니다.

3. 아래 공식 저장소의 **같은 버전** 파일 두 개를 새 임시 폴더에 다운로드합니다. 비공개/404/파일 누락/검증 실패이면 중단합니다. AI가 인증정보를 요청하거나 다른 사이트에서 대신 받지 않습니다.

```bash
nubidal_download_dir="$(mktemp -d "${TMPDIR:-/tmp}/nubidal-install.XXXXXX")"
cd "$nubidal_download_dir"
curl --fail --location --proto '=https' --tlsv1.2 \
  'https://github.com/SoulJ-K/my-nubidal/releases/download/v0.1.1/nubidal-0.1.1-macos-arm64.zip' \
  --output 'nubidal-0.1.1-macos-arm64.zip'
curl --fail --location --proto '=https' --tlsv1.2 \
  'https://github.com/SoulJ-K/my-nubidal/releases/download/v0.1.1/SHA256SUMS.txt' \
  --output 'SHA256SUMS.txt'
shasum -a 256 -c SHA256SUMS.txt
```

`shasum`은 파일 내용을 비교하는 SHA-256 검사입니다. 공식 Release의 값과 같은지 확인하며, Apple 공증을 대신하지 않습니다. 다운로드나 검사가 실패하면 다음 명령을 실행하지 않습니다.

4. 성공한 압축 파일을 새 폴더에 풀고 설치 전 검사를 실행합니다.

```bash
ditto -x -k 'nubidal-0.1.1-macos-arm64.zip' "$nubidal_download_dir/unpacked"
bash "$nubidal_download_dir/unpacked/nubidal-0.1.1-macos-arm64/install-mac.command" --check
```

5. 검사 통과 후 같은 도구를 `--install`로 실행합니다. 앱 파일만 복사하고 자동 실행하지 않습니다. 관리자 권한을 요청하지 않습니다.

```bash
bash "$nubidal_download_dir/unpacked/nubidal-0.1.1-macos-arm64/install-mac.command" --install
```

6. 설치된 앱의 존재와 `codesign --verify --deep --strict "$HOME/Applications/누비달.app"` 결과를 확인합니다. 사용자에게 Finder에서 앱을 열도록 안내합니다. 새 알이 실제로 보였는지 확인하기 전에는 실행 완료라고 말하지 않습니다.

<a id="read-section-6"></a>
## 첫 실행이 차단될 때

### 확인되지 않은 개발자·Apple이 검사할 수 없음

- 이 체험판의 공증 상태를 설명하고 사용자의 선택을 기다립니다.
- 사용자가 실행을 원하면 앱을 한 번 연 뒤 **시스템 설정 → 개인정보 보호 및 보안**의 해당 앱에 대한 **확인 없이 열기**(Open Anyway)가 보이는지 확인하도록 한 단계씩 안내합니다.
- 화면·문구는 macOS 버전에 따라 다를 수 있습니다.
- [Apple 공식 안내](https://support.apple.com/ko-kr/102445)

- **손상됨·컴퓨터를 손상시킴·검증 실패:** 앱을 실행하지 말고 공식 Release에서 다시 받아 검사합니다. 경고를 우회하지 않습니다.
- `sudo`, `xattr -dr`, `spctl --master-disable` 또는 비슷한 명령으로 보안 검사를 해제하지 않습니다. 사용자 비밀번호를 대신 입력하지 않습니다.
- 알이 안 보이면 메뉴 막대의 ‘누비달’ 메뉴 존재 여부와 오류 메시지를 먼저 확인합니다. 자료 폴더 삭제·펫 초기화·다른 앱 강제 종료를 해결책으로 사용하지 않습니다.

<a id="read-section-7"></a>
## 자료와 확인 범위

- 기존 자료가 없는 첫 실행 때 이 Mac 안에 자기 펫 자료를 만듭니다. 개발자의 펫과 연결하거나 자료를 가져오지 않습니다.
- 앱 삭제와 펫 자료 삭제는 별개입니다. 설치·문제 해결을 위해 `Nubidal/data`를 지우지 않습니다.
- 앱이 완전히 종료되거나 Mac이 잠든 동안 정시 알림을 보장하지 않습니다. 다시 열면 지난 미확인 알림을 처리합니다. 여러 반복 회차를 놓쳤다면 가장 최근의 지난 회차 하나를 알리고 다음 예정 회차로 이어갑니다.
- Google Calendar는 배포용 계정 연결 설정과 실제 계정 검증이 별도로 필요합니다. 기본 설치 성공 조건에 포함하지 않습니다.
- 로컬 앱 묶음·격리 실행 검사와 다른 사람 Mac의 실제 다운로드·보안 경고·알림 권한·장기 사용은 구분합니다. 로컬에서는 압축 해제·파일 검증·별도 폴더 설치·새 알·저장 후 재실행을 검사했습니다. 상대방 Mac의 첫 설치는 아직 확인하지 않았습니다.

<a id="read-section-8"></a>
## 배포·검증 범위

이 문서와 설치 파일은 `SoulJ-K/my-nubidal`의 공식 Releases에서 제공합니다. 설치 파일은 로컬에서 검증했으며, 다른 Mac에서의 첫 실행·보안 확인·권한과 장기 사용은 별도 확인이 필요합니다. 새 알이 실제로 보이는지 확인한 뒤에만 설치·실행 완료라고 판단합니다.

이 안내는 2026-12-08에 v0.1.1의 실제 설치 도구 동작과 대조해 기존 자료 확인 절차를 보완했습니다. 저장소 문서만 수정해도 이미 게시한 ZIP 안의 안내와 태그 문서가 바뀌지는 않습니다. 현재 수정은 앱·설치 도구의 코드 변경이나 새 배포를 뜻하지 않습니다.
