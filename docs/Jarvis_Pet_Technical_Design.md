# My Nubidal 기술 설계

[제품 요구사항](Jarvis_Pet_PRD.md) · [성장 설계](Jarvis_Pet_Character_and_Growth_Design.md) · [저장 결정](ADR-001-local-pet-storage.md) · [남은 작업](Jarvis_Pet_Backlog.md)

## 구현 구조

Electron으로 데스크톱 창과 운영체제 기능을 연결하고, TypeScript로 펫·비서 로직을 구현한다. 화면은 HTML·CSS·SVG로 그린다. SQLite는 Node의 `node:sqlite`를 사용한다. 정확한 도구 버전은 [package.json](../package.json)과 [고정 의존성](../package-lock.json)을 따른다.

| 위치 | 책임과 코드 |
|---|---|
| `src/pet/` | 외부 AI 없이 생활·돌봄·감정 반응·성장·조용히 모드·숨김 판단. [성장](../src/pet/growth.ts), [숨김](../src/pet/pet-visibility.ts) |
| `src/assistant/` | 요청 해석·타이머·일정·재알림·할 일·메모·준비 제안. [요청 경로](../src/assistant/request-route.ts), [목록 제어](../src/assistant/panel-controller.ts) |
| `src/storage/` | 자료 검증·저장·변환·스냅샷. [지원 형식](../src/storage/store-formats.ts) |
| `src/main/` | Electron 창·메뉴·알림·기기 기능과 서비스 연결. [앱 시작](../src/main/app.ts), [창](../src/main/windows.ts) |
| `src/preload/` | 화면에 필요한 제한된 통신 함수 노출. [펫 연결](../src/preload/index.ts) |
| `src/renderer/` | 펫·입력·목록·결과 카드 화면. [펫](../src/renderer/pet.ts), [입력창](../src/renderer/prompt.ts) |
| `src/shared/` | 화면과 서비스 사이의 형식과 입력 검증 |
| `scripts/`, `tests/` | 빌드·패키지·백업 도구와 합성 자료 검사 |

화면에서 요청을 보내면 제한된 통신 경로가 인자와 호출 대상을 확인하고 서비스가 해석·검증한다. 등록·변경은 확인 카드 또는 명시적 동작을 거친 뒤 저장하며, 성공 후 화면을 갱신한다. 화면에 일반 파일·SQL·셸 실행 권한을 주지 않는다.

## 주요 기능 연결

- 일정과 반복: [시간 해석](../src/assistant/time-parser.ts), [반복](../src/assistant/recurrence.ts), [일정 서비스](../src/assistant/reminders.ts). 회차와 반복 규칙을 구분하고 월말 날짜 정책을 검증한다.
- 결과 확인과 재알림: [followup](../src/assistant/followup.ts). 사용자 응답을 완료 기준으로 하며 미확인 상태를 유지한다.
- 할 일·체크리스트: [tasks](../src/assistant/tasks.ts). 상위 완료와 하위 체크를 분리한다.
- 연결: [앱·웹 묶음](../src/main/bundle-links.ts). 선택한 대상을 검증하고 사용자 동작으로 연다.
- 기기 내 AI: [해석 검증](../src/assistant/on-device-interpretation.ts), [Mac 연결](../src/main/apple-interpretation.ts), [Swift 도우미](../scripts/apple-interpretation.swift). 지원되는 Mac에서 어린이부터 한 요청의 해석을 돕는다. 응답 검증·확인 전 자동 등록하지 않는다.
- 캘린더: [서비스](../src/assistant/apple-calendar.ts), [Mac 연결](../src/main/apple-calendar.ts), [Google 연결](../src/main/google-calendar.ts). 펫에 먼저 저장하고 대상별 확인·전달 상태를 유지한다. 불확실한 외부 쓰기를 무조건 중복 실행하지 않는다. Google 실계정 검증은 남아 있다.
- 성장과 준비: [성장 판단](../src/pet/growth.ts), [준비 제안](../src/assistant/preparation.ts). 초대와 실제 단계 변경, 제안과 날짜 변경을 구분한다.
- 숨기기: [표시 상태](../src/pet/pet-visibility.ts)와 [저장소](../src/storage/pet-visibility-repository.ts). 알림 완료와 창 숨김을 분리한다. 첫 표시·수동 재표시에는 `showPetWithEntrance`가 재생 신호를 보내며, 숨기면 취소한다. 자동 알림 표시 경로는 이 재생 함수를 사용하지 않는다. 화면은 기존 상태에 일회성 애니메이션을 더하고 끝나거나 취소되면 정리한다. 추가 주기 타이머나 저장소는 만들지 않는다.

## 자료 위치와 호환성

개발 기본 경로는 `~/Library/Application Support/Jarvis Pet Dev`다. [개발 경로 선택](../src/main/dev-userdata.ts)은 실행기가 이미 지정한 경로를 덮어쓰지 않는다. 실제 개인 자료를 개발 환경 변수로 지정하지 않는다.

공개 설치 앱은 `~/Library/Application Support/Nubidal/data`에 새 자료를 만든다. 공개 실행기·식별값·최소 OS·저장소 주소는 [mac-release.mjs](../scripts/lib/mac-release.mjs)가 정한다. `JARVIS_PET_USERDATA`와 내부 저장 형식 이름은 기존 자료 호환용이므로 제품명 변경만을 이유로 바꾸지 않는다.

[저장 형식 목록](../src/storage/store-formats.ts)은 필수 파일·선택 저장소와 읽을 수 있는 이전 버전의 기준이다. 변경 전 사본을 남기고 손상·누락·알 수 없는 형식은 거절한다. [스냅샷](../src/storage/snapshots.ts)과 수동 백업 도구가 같은 규칙을 따른다. 자세한 이유는 [ADR-001](ADR-001-local-pet-storage.md)에 있다.

<a id="development-checks"></a>
## 개발과 검사

Node.js 24와 npm을 사용한다. 저장소 폴더의 터미널에서 실행한다.

```bash
npm ci
npm run typecheck
npm run test:ci
npm run test:mac-release
```

`test:ci`는 빌드 후 독립 Node에서 합성 자료로 검사한다. 기본 경로에서 Electron 앱을 시작하지 않으며 실제 화면·권한이 필요한 검사는 제외한다. `test:mac-release`의 기본 검사는 공개 자료 위치·설정 분리·설치 거부 조건·설치 안내를 확인한다. 실제 배포 압축 검사는 `--artifact` 옵션을 명시한 별도 검사다.

macOS에서 백업 자료·이전 형식·복원 보존을 검사하려면 다음을 사용한다. 앱을 실행하지 않는 기본 검사이며 새 격리 작업 폴더에만 자료를 만든다.

```bash
node scripts/test-manual-backup.mjs
```

실제 화면 확인은 기본 검사와 다르다. 필요할 때 별도 합성 프로필로 `npm run build` 뒤 `node scripts/test.mjs --desktop`을 실행한다. 실제 설치 펫을 검사에 사용하거나 재시작하지 않는다. 전체 자동 검사 통과만으로 다른 Mac·권한·장기 생활까지 검증됐다고 표현하지 않는다.

Mac 기본 빌드에는 Xcode Command Line Tools와 Node 24 헤더가 필요하다. 네이티브 빌드는 이미 설치된 헤더를 사용하며 필요하면 `NODE_HEADERS_DIR`로 위치를 지정한다. `npm run build -- --headless`는 TypeScript와 화면 파일만 만들고 Mac 전용 도우미는 빌드하지 않는다. `npm start`는 빌드 뒤 개발 앱을 여는 명령이며 검수 편의로 자동 실행하지 않는다.

## 배포

`npm run package:mac:release`는 M칩 Mac에서 공개용 새 펫 실행기와 최소 macOS 26 설정으로 묶는다. 기존 사용자 자료를 사용하는 옵션과 혼용하지 못하게 한다. 앱 코드·설치 도구·설치 안내만 허용 목록에 넣고, ZIP·파일 검증값·배포 메타데이터를 만든다. 패키지를 만드는 동작과 외부 업로드는 별개다.

공개 첫 설치 도구는 기존 앱·자료가 있으면 덮어쓰지 않고 중단한다. 임시 서명과 Apple 공증은 다르며, 현재 공증은 완료되지 않았다. 사용자용 절차는 [INSTALL.md](../INSTALL.md)를 따른다.

## 수동 백업과 복원

[pet-backup.mjs](../scripts/pet-backup.mjs)는 `inspect`, `backup`, `verify`, `restore`, `snapshots`, `restore-snapshot` 명령을 제공한다. 실제 자료에 적용하기 전 앱을 정상 종료하고 사용 중이 아닌지 확인한다. 복원은 새 위치에만 만들며 원래 앱·자료를 덮어쓰거나 자동 실행하지 않는다. 지원 옵션은 도구의 안내를 확인한다.

## 확인 범위

기능별 검사는 `tests/`에 있다. 공개 코드 구성 검사의 실제 실행 결과는 [README의 검사 범위](../README.md#source-checks)에서 확인한다. 기존 배포 시연·설치 검사 기록과 이번 소스 정리 검사를 구분한다. 이번 구성에는 개발자의 개인 기록·원본 요청 문장·옛 비공개 Git 이력을 포함하지 않는다.
