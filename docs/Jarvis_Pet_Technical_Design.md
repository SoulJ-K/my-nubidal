# My Nubidal 기술 설계

[제품 요구사항](Jarvis_Pet_PRD.md) · [성장 설계](Jarvis_Pet_Character_and_Growth_Design.md) · [저장 결정](ADR-001-local-pet-storage.md) · [남은 작업](Jarvis_Pet_Backlog.md)

2026-12-08 기준 앱 코드 `09638d9`와 이후 소스의 단계별 식사·메뉴·성체 외형 변경을 대조한 문서다. 추가 변경의 배포·개인 설치 반영은 별도다. 아래 검사 파일은 검증 경로이며, 파일이 있다는 사실만으로 실행 통과를 뜻하지 않는다. 실제 실행 기록은 [README의 검사 범위](../README.md#source-checks)에서 구분한다.

**바로가기**

- [구현 구조](#read-section-1)
- [기능·구현·검사 연결](#read-section-2)
- [자료 위치와 호환성](#read-section-3)
- [개발과 검사](#read-section-4)
- [배포](#read-section-5)
- [수동 백업과 복원](#read-section-6)
- [확인 범위](#read-section-7)

<a id="read-section-1"></a>
## 구현 구조

Electron으로 데스크톱 창과 운영체제 기능을 연결하고, TypeScript로 펫·비서 로직을 구현한다. 화면은 HTML·CSS·SVG로 그린다. SQLite는 Node의 `node:sqlite`를 사용한다.

정확한 도구 버전은 [package.json](../package.json)과 [고정 의존성](../package-lock.json)을 따른다.

### `src/pet/`

- 외부 AI 없이 생활·돌봄·감정 반응·성장·조용히 모드·숨김 판단. [성장](../src/pet/growth.ts), [숨김](../src/pet/pet-visibility.ts)

### `src/assistant/`

- 요청 해석·타이머·일정·재알림·할 일·메모·준비 제안. [요청 경로](../src/assistant/request-route.ts), [목록 제어](../src/assistant/panel-controller.ts)

### `src/storage/`

- 자료 검증·저장·변환·스냅샷. [지원 형식](../src/storage/store-formats.ts)

### `src/main/`

- Electron 창·메뉴·알림·기기 기능과 서비스 연결. [앱 시작](../src/main/app.ts), [창](../src/main/windows.ts)

### `src/preload/`

- 화면에 필요한 제한된 통신 함수 노출. [펫 연결](../src/preload/index.ts)

### `src/renderer/`

- 펫·입력·목록·결과 카드 화면. [펫](../src/renderer/pet.ts), [입력창](../src/renderer/prompt.ts)

### `src/shared/`

- 화면과 서비스 사이의 형식과 입력 검증

### `scripts/`, `tests/`

- 빌드·패키지·백업 도구와 합성 자료 검사

화면에서 요청을 보내면 제한된 통신 경로가 인자와 호출 대상을 확인하고 서비스가 해석·검증한다. 등록·변경은 확인 카드 또는 명시적 동작을 거친 뒤 저장하며, 성공 후 화면을 갱신한다. 화면에 일반 파일·SQL·셸 실행 권한을 주지 않는다.

<a id="feature-map"></a>
<a id="read-section-2"></a>
## 기능·구현·검사 연결

사용자에게 제공하는 기능을 다음 연결로 관리한다. 조건·제한의 제품 설명은 [제품 요구사항](Jarvis_Pet_PRD.md), 생활 시간·표현은 [성장 설계](Jarvis_Pet_Character_and_Growth_Design.md)에 있다.

### 알 돌봄·부화·몸 색·이름

**주요 구현:** [알 생활](../src/pet/egg-life.ts), [부화](../src/pet/lifecycle.ts), [부화 창](../src/main/hatch-window.ts)

**관련 검사:** [부화 상태](../tests/lifecycle.test.ts), [제품 연결](../tests/hatch-product.test.ts)

### 아기 생활·교감·감정구슬·눈 표정

**주요 구현:** [생활](../src/pet/baby-life.ts), [교감](../src/pet/baby-social.ts), [화면](../src/renderer/pet.ts)

**관련 검사:** [생활](../tests/baby-life.test.ts), [교감](../tests/baby-social.test.ts)

식사는 `MEAL_INTERVAL_MS`의 아기 30분·어린이 3시간·성체 8시간을 따른다. [생활 저장소](../src/storage/baby-life-repository.ts)가 저장된 성장 단계를 읽어 표시와 먹이 제공 검증에 함께 전달한다. 배고픈 동안 먹이를 유지하고, 같은 식사 기회의 식별값은 수면·알림·재시작을 지나도 유지한다. [생활 연속성 검사](../tests/baby-v02.test.ts)에서 단계별 경계·뒤늦은 제공·이전 먹이 중복 거절·성장 전환·간식·재시작을 확인한다.

저장 형식 버전 7과 기존 `hungerMs`의 30분 상한은 유지한다. 긴 식사 간격은 마지막 식사 완료 시각 또는 선택 필드 `hungerStartedElapsedMs`로 계산한다. 필드가 없는 자료는 기존 배고픔 경과를 기준으로 이어받으며, 기존 도구가 읽던 필수 구조를 바꾸지 않는다.

### 어린이·성체 성장과 장면

**주요 구현:** [성장](../src/pet/growth.ts), [장면](../src/main/growth-scene.ts), [저장](../src/storage/growth-repository.ts)

**관련 검사:** [규칙](../tests/growth.test.ts), [장면](../tests/growth-scene.test.ts)

성체 외형은 [표시 스타일](../src/renderer/styles.css)의 성체 선택자에만 적용한다. 아기·어린이 몸통은 64×56을 유지하고, 성체는 54×52와 눈 85% 배율을 쓴다. 몸통 중심과 바닥 기준선은 유지하고 얼굴의 가로 위치를 보정한다. 기존 창·입력 영역과 저장 형식은 유지한다. [성장 화면 검사](../tests/growth-scene-smoke.ts)로 전환·카드 배치·표시 상태를 확인하며, 실제 설치 앱의 갱신과 장기 사용은 별도다.

[메뉴 조립](../src/main/app.ts)은 생활의 내부 `baby` 식별값과 실제 성장 단계(`baby`·`child`·`adult`)를 구분한다. 안내 메뉴와 열기 조건은 해당 단계에만 적용하고, 어린이 이상에서 공유하는 AI·제안 기능 조건은 유지한다. 성체 초대 표시 기록은 「이어보기」의 근거로 쓰지 않으며, 성체 완료 상태에서는 이전 성장 장면 기록이 남아 있어도 성장 메뉴를 만들지 않는다. [시작 검사](../tests/startup.test.ts)는 격리된 실제 앱에서 네 단계의 메뉴와 재실행을, [성장 화면 검사](../tests/growth-scene-smoke.ts)는 성체 전환 직후의 메뉴 제거를 확인한다.

### 여러 타이머·이름+시간·메뉴 막대

**주요 구현:** [타이머](../src/assistant/timer.ts), [앱 연결](../src/main/app.ts)

**관련 검사:** [타이머](../tests/timer.test.ts), [여러 타이머](../tests/timer-v02.test.ts), [이름 확인 화면](../tests/named-timer-smoke.ts)

### 일정 해석·시각 확인·등록

**주요 구현:** [요청 분류](../src/assistant/request-route.ts), [해석](../src/assistant/time-parser.ts), [일정](../src/assistant/reminders.ts)

**관련 검사:** [해석](../tests/time-parser.test.ts), [등록](../tests/reminders.test.ts), [어린이 화면](../tests/child-time-smoke.ts)

### 반복·회차 변경·월말·재시작

**주요 구현:** [반복 계산](../src/assistant/recurrence.ts), [일정 저장](../src/storage/schedule-repository.ts)

주간 반복 변경은 기존 반복 규칙의 식별값을 유지하면서 요일·시각·다음 대기 회차를 한 번에 저장한다. 날짜가 바뀌면 새 날짜에 맞는 회차 식별값을 사용한다. 건너뛴 주간 회차는 그 날짜만 제외하며, 다른 날짜의 알림은 새 규칙에 따라 찾는다. 확인 전에 회차나 규칙이 달라졌으면 목록에서 다시 열도록 안내한다.

**관련 검사:** [반복](../tests/recurrence.test.ts), [재시작](../tests/schedule-restart.test.ts)

### 결과 확인·재알림·완료 되돌리기

**주요 구현:** [결과](../src/assistant/followup.ts), [카드](../src/main/result-card-window.ts)

**관련 검사:** [회차·결과](../tests/followup.test.ts), [통합](../tests/v02-integration.test.ts)

### 문장으로 변경·취소·선택

**주요 구현:** [편집 요청](../src/assistant/edit-request.ts), [목록 제어](../src/assistant/panel-controller.ts)

**관련 검사:** [편집](../tests/edit-request.test.ts)

### 날짜별 조회·주간 요약·회차 이동

**주요 구현:** [요약](../src/assistant/today-summary.ts), [목록 화면](../src/renderer/prompt.ts)

**관련 검사:** [요약](../tests/today-summary.test.ts), [주간 화면](../tests/child-weekly-summary-smoke.ts)

### 날짜만 있는 할 일·체크리스트

**주요 구현:** [할 일](../src/assistant/tasks.ts), [입력](../src/assistant/task-request.ts)

**관련 검사:** [할 일](../tests/tasks.test.ts), [화면](../tests/tasks-smoke.ts)

### 앱·웹 단일 연결·묶음

**주요 구현:** [앱 확인](../src/main/installed-app.ts), [묶음 실행](../src/main/bundle-links.ts)

[반복 일정 처리](../src/assistant/reminders.ts)는 대기 중인 회차를 알림 상태로 저장한 직후, 예정 시각부터 60초 이내면 자동 열기 설정을 확인한다. 알림의 정시·지연 분류 기준은 기존 2초를 유지한다. 재알림·재시작 복구는 자동 열기 경로를 거치지 않는다. [앱](../src/main/app.ts)은 펫 숨김과 관계없이 화면 잠금 중이 아닐 때 검증된 웹주소만 기본 브라우저로 전달한다.

[일정 저장소](../src/storage/schedule-repository.ts)는 자동 열기를 끈 반복 일정의 식별값만 `manual_repeat_pages`에 저장한다. [연결 관리](../src/renderer/prompt.ts)에서 단일 주소와 설정은 함께 저장하고, 묶음 설정은 변경 즉시 저장한다. [결과 카드](../src/renderer/result-card.ts)의 직접 열기는 [창](../src/main/prompt-window.ts)과 [현재 카드·회차](../src/assistant/panel-controller.ts)를 확인한 뒤 저장된 웹페이지를 다시 읽는다. 주소는 카드에서 받지 않는다.

**관련 검사:** [앱](../tests/app-link.test.ts), [웹](../tests/page-link.test.ts), [묶음·반복 자동 열기](../tests/bundle-links.test.ts), [단일 설정](../tests/page-link-smoke.ts), [묶음 설정](../tests/child-weekly-summary-smoke.ts), [숨김 중 알림과 재알림](../tests/pet-visibility-smoke.ts)

### 메모·가르친 조회 표현

**주요 구현:** [메모](../src/assistant/memos.ts), [표현](../src/assistant/query-phrases.ts)

**관련 검사:** [메모](../tests/memos.test.ts), [표현 화면](../tests/query-phrase-smoke.ts)

### 조용히 모드·숨김·등장 연출

**주요 구현:** [조용히](../src/pet/quiet-mode.ts), [숨김](../src/pet/pet-visibility.ts), [창](../src/main/windows.ts)

**관련 검사:** [조용히](../tests/quiet-mode.test.ts), [숨김](../tests/pet-visibility.test.ts), [표시·연출](../tests/pet-visibility-smoke.ts)

### 아침·저녁 안내

**주요 구현:** [아침](../src/pet/morning-guidance.ts), [저녁](../src/pet/evening-guidance.ts)

**관련 검사:** [아침](../tests/morning-guidance.test.ts), [저녁](../tests/evening-guidance.test.ts)

### 먼저 청하기·미루기 몸짓·시각 변경 제안

**주요 구현:** [청하기](../src/pet/child-ask.ts), [미루기 장면](../src/main/child-snooze-scene.ts), [제안](../src/assistant/move-proposal.ts)

**관련 검사:** [청하기](../tests/child-ask.test.ts), [미루기 화면](../tests/child-snooze-smoke.ts), [제안](../tests/move-proposal.test.ts)

### 성체 준비 할 일 연결·제안

**주요 구현:** [준비](../src/assistant/preparation.ts), [할 일 형식](../src/shared/task.ts)

**관련 검사:** [수락·거절·만료](../tests/tasks.test.ts)

### 기기 내 AI 해석 도움

**주요 구현:** [응답 검증](../src/assistant/on-device-interpretation.ts), [Mac 연결](../src/main/apple-interpretation.ts), [모델](../scripts/apple-interpretation.swift)

배경과 알림 요청을 나눠 읽을 때, 기기 내 AI는 원문에 있는 마지막 요청 부분을 그대로 선택한다. [시각 해석](../src/assistant/time-parser.ts)이 실제 날짜·시각·반복 요일을 정하고 확인 카드에 표시한다. 등록은 같은 확인 버튼을 거친다.

**관련 검사:** [AI 검증](../tests/on-device-interpretation.test.ts)

### iCloud·Google 캘린더 추가·복구

**주요 구현:** [서비스](../src/assistant/apple-calendar.ts), [Mac](../src/main/apple-calendar.ts), [Google](../src/main/google-calendar.ts), [인증 연결](../src/main/google-calendar-desktop.ts)

**관련 검사:** [캘린더](../tests/apple-calendar.test.ts), [Google](../tests/google-calendar.test.ts)

### 알림 허용·최초 안내·전달 대기열

**주요 구현:** [설정](../src/main/notification-guidance.ts), [최초 안내](../src/main/notification-introduction.ts), [대기열](../src/main/notification-queue.ts)

**관련 검사:** [설정 화면](../tests/notification-guidance-smoke.ts), [최초 안내](../tests/notification-introduction.test.ts), [대기열](../tests/notification-queue.test.ts)

### 와이파이 연결 끊김 안내

**주요 구현:** [판정](../src/pet/wifi-guidance.ts), [Mac 관찰](../src/main/wifi-path-monitor.ts)

**관련 검사:** [규칙](../tests/wifi-guidance.test.ts), [화면](../tests/wifi-guidance-smoke.ts)

### 휴지통 선택·삭제·Dock 간식

**주요 구현:** [선택 흐름](../src/main/snack-flow.ts), [삭제](../src/main/trash-snack.ts), [Dock](../src/main/dock-snack.ts)

**관련 검사:** [선택](../tests/trash-snack-selection.test.ts), [삭제](../tests/trash-snack.test.ts), [Dock](../tests/dock-snack.test.ts)

### 알·아기·어린이 사용 안내

**주요 구현:** [알](../src/main/egg-onboarding.ts), [아기](../src/main/baby-onboarding.ts), [어린이](../src/main/child-onboarding.ts)

**관련 검사:** [알](../tests/egg-onboarding.test.ts), [아기](../tests/baby-onboarding.test.ts), [어린이](../tests/child-onboarding.test.ts)

### 저장·변환·자동 사본·수동 복원

**주요 구현:** [형식](../src/storage/store-formats.ts), [자동 사본](../src/storage/snapshots.ts), [백업 도구](../scripts/pet-backup.mjs)

**관련 검사:** [형식](../tests/store-formats.test.ts), [자동 사본](../tests/snapshots.test.ts), [수동 복원](../tests/manual-backup.test.mjs)

### 개발·공개 앱 분리·패키지·설치

**주요 구현:** [개발 위치](../src/main/dev-userdata.ts), [공개 묶기](../scripts/package-mac-release.mjs), [설치](../scripts/install-mac.command)

**관련 검사:** [위치](../tests/dev-userdata.test.ts), [배포 검사](../scripts/test-mac-release.mjs)

### 연결 시 지켜야 하는 실제 동작

- 상태의 기초 생애(`egg`·`baby`)와 성장 단계(`baby`·`child`·`adult`)는 별도로 저장한다. 코드의 `stage === 'baby'`만 보고 어린이·성체 기능을 제외하면 안 된다. [앱 연결](../src/main/app.ts)이 두 상태를 결합한다.
- 기기 내 AI는 규칙 실패 뒤의 제한된 한 문장을 처리한다. 날짜·시간·제목 근거를 검증하고 5초 제한·취소·화면 세션 확인을 거친다. 실패하면 기존 안내를 유지한다.
- 캘린더는 대상 선택과 펫 저장을 분리한다.

    새로운 일회성 시각 일정은 건별 추가, 할 일은 저장 후 종일 추가 확인을 거친다.

    불확실한 전송은 같은 대상에서 확인하며 다른 캘린더로 무조건 재전송하지 않는다.

    수정·삭제 동기화는 없다.

    Google 인증 자료는 시스템 암호화 가능 여부를 확인해 별도 보관하며 공개 배포 설정·실계정 검증은 남아 있다.

- `showPetWithEntrance`는 첫 표시·수동 재표시에만 연출 신호를 보낸다. 자동 알림 표시는 별도 경로이며 숨길 때 취소한다. 연출을 위해 주기 타이머나 새 저장소를 추가하지 않았다.
- 반복 조회는 변경 식별값·캐시·다음 시각 경계로 갱신한다. [갱신 제어](../src/main/refresh-gate.ts), [대기 검사](../tests/idle-refresh.test.ts)를 확인해 매 순간 전체 저장소를 다시 읽는 변경을 피한다.

<a id="read-section-3"></a>
## 자료 위치와 호환성

개발 기본 경로는 `~/Library/Application Support/Jarvis Pet Dev`다. [개발 경로 선택](../src/main/dev-userdata.ts)은 실행기가 이미 지정한 경로를 덮어쓰지 않는다. 실제 개인 자료를 개발 환경 변수로 지정하지 않는다.

공개 설치 앱은 `~/Library/Application Support/Nubidal/data`를 사용한다. 자료가 없으면 새 알을 만들며, 이미 자료가 있으면 기존 자료를 읽는 경로다.

설치 도구 자체가 이 폴더의 존재를 검사하지 않으므로 [설치 안내](../INSTALL.md)에서 별도로 확인한다. 공개 실행기·식별값·최소 OS·저장소 주소는 [mac-release.mjs](../scripts/lib/mac-release.mjs)가 정한다.

`JARVIS_PET_USERDATA`와 내부 저장 형식 이름은 기존 자료 호환용이므로 제품명 변경만을 이유로 바꾸지 않는다.

[저장 형식 목록](../src/storage/store-formats.ts)은 필수 파일·선택 저장소와 읽을 수 있는 이전 버전의 기준이다. 변경 전 사본을 남기고 손상·누락·알 수 없는 형식은 거절한다.

[스냅샷](../src/storage/snapshots.ts)과 수동 백업 도구가 같은 규칙을 따른다. 자세한 이유는 [ADR-001](ADR-001-local-pet-storage.md)에 있다.

<a id="development-checks"></a>
<a id="read-section-4"></a>
## 개발과 검사

Node.js 24와 npm을 사용한다. 저장소 폴더의 터미널에서 실행한다.

```bash
npm ci
npm run typecheck
npm run test:ci
npm run test:mac-release
```

`test:ci`는 빌드 후 독립 Node에서 합성 자료로 검사한다. 기본 경로에서 Electron 앱을 시작하지 않으며 실제 화면·권한이 필요한 검사는 제외한다.

`test:mac-release`의 기본 검사는 공개 자료 위치·설정 분리·설치 거부 조건·설치 안내를 확인한다. 실제 배포 압축 검사는 `--artifact` 옵션을 명시한 별도 검사다.

macOS에서 백업 자료·이전 형식·복원 보존을 검사하려면 다음을 사용한다. 앱을 실행하지 않는 기본 검사이며 새 격리 작업 폴더에만 자료를 만든다.

```bash
node scripts/test-manual-backup.mjs
```

실제 화면 확인은 기본 검사와 다르다. 필요할 때 별도 합성 프로필로 `npm run build` 뒤 `node scripts/test.mjs --desktop`을 실행한다. 실제 설치 펫을 검사에 사용하거나 재시작하지 않는다.

전체 자동 검사 통과만으로 다른 Mac·권한·장기 생활까지 검증됐다고 표현하지 않는다.

Mac 앱 실행·배포용 기본 빌드에는 Xcode Command Line Tools와 Node 24 헤더가 필요하다. 네이티브 빌드는 이미 설치된 헤더를 사용하며 필요하면 `NODE_HEADERS_DIR`로 위치를 지정한다.

`npm run build -- --headless`는 TypeScript와 화면 파일만 만들고 Mac 전용 도우미는 빌드하지 않는다. `npm start`는 빌드 뒤 개발 앱을 여는 명령이며 검수 편의로 자동 실행하지 않는다.

<a id="release-process"></a>
<a id="read-section-5"></a>
## 배포

공식 저장소는 [SoulJ-K/my-nubidal](https://github.com/SoulJ-K/my-nubidal) 하나다. 개발 코드·문서·변경 검토·병합과 설치 파일 배포를 같은 저장소에서 관리한다.

이전 `jarvis-pet`·`My-Jarvis`에는 새 개발 결과나 배포 파일을 전송하지 않는다.

### 개발 코드와 설치 앱의 갱신 구분

#### 개발 코드와 문서

- 승인된 변경을 검사하고 PR을 `main`에 병합했을 때

#### Releases의 설치 ZIP

- 해당 코드를 새 버전 앱으로 제작·검사하여 별도로 게시했을 때

#### 다른 사람이 이미 설치한 앱

- 자동 갱신되지 않는다.
- 현재 공개 설치 도구는 기존 앱을 덮어쓰지 않는 첫 설치용이다.
- 자료 폴더는 안내에 따라 별도 확인한다.

현재 [GitHub 자동 검사](../.github/workflows/ci.yml)는 PR의 의존성 설치·자료형 검사·비표시 검사와 업데이트 순수 로직 검사를 수행한다. 앱을 만들어 Releases에 게시하는 자동화와 설치된 앱의 자동 업데이트는 구현되어 있지 않다.

릴리즈는 제작 시점 코드로 만든 고정된 파일이므로 이후 `main` 변경이 기존 ZIP에 들어가지 않는다.

### 새 버전 배포 순서

1. 배포할 기능과 수정 범위를 정하고 승인된 코드를 검사한다. `package.json`·`package-lock.json`의 버전, INSTALL.md의 파일명·다운로드 주소와 관련 소개를 같은 버전으로 맞춘다.
2. 공개용 앱을 별도 공간에서 제작하고 아래 배포 검사를 수행한다. 개인 기록·인증정보·개인 설치 설정은 포함하지 않는다. 제작 기준 커밋과 버전 변경을 남겨 어떤 코드로 만든 파일인지 확인할 수 있게 한다.
3. 승인된 변경의 PR 검사·`main` 병합과 원본 동기화를 확인한다. 병합 결과가 제작 기준과 다르면 그 차이가 앱에 영향을 주는지 확인하고 필요하면 다시 제작·검사한다.
4. 게시 승인을 받은 새 버전의 태그와 Release를 `my-nubidal`에 만들고 ZIP·SHA256SUMS.txt·release.json을 게시한다.

    이전 버전 파일을 새 내용으로 덮어쓰지 않는다.

    ZIP 안의 INSTALL.md는 제작 당시 사본이다.

    저장소 문서 수정만으로 기존 ZIP·태그 문서·Release 설명까지 바뀌지 않으며, 공개 설명 정정과 새 앱 제작을 구분한다.

5. 로그인 없는 공개 다운로드로 파일 검증값과 설치 안내를 대조한다. 코드 병합·배포 게시·실제 설치 확인을 각각 구분해 보고한다.

개발할 때마다 배포할 필요는 없다. 전달할 개선 사항이 모이면 새 버전을 배포한다. 앱 기능 고도화와 배포 작업은 별개다. 앱 내 자동 다운로드·백그라운드 업데이트나 릴리즈 자동 제작·게시를 추가하려면 자료 보존·서명·복구 기준을 포함한 별도 개발 범위로 정한다.

### 기존 공개 설치본 업데이트

v0.1.3에서 [업데이트 실행 도구](../scripts/update-mac.command), [사용자 안내·확인](../scripts/update-mac.cjs), [교체·백업 처리](../scripts/lib/mac-update.cjs)를 추가했다. `package-mac.mjs`가 공개 앱에만 두 JavaScript 파일을 넣어 서명하고, 배포 ZIP에는 실행 가능한 `업데이트.command`를 넣는다. 새 앱에 포함된 Electron의 Node 실행 모드를 사용하므로 별도 Node 설치가 필요 없다. 기존 v0.1.0·v0.1.1·v0.1.2 ZIP은 보존하며, 기존 사용자도 새 v0.1.3 ZIP의 도구를 사용한다.

- 기본 탐색은 `~/Applications/누비달.app`와 `/Applications/누비달.app`이다. 둘 다 있으면 사용자가 선택할 때까지 거절한다. 공개 bundle ID·서명·실행기 전체 내용·버전 세 필드의 일치와 저장 위치를 확인한다. 개인용 앱은 거절한다.
- 엄격한 정식 버전 비교로 같은 버전은 변경하지 않고 이전 버전으로의 교체는 거절한다. `--check`는 읽기 전용이며 `--apply --yes` 또는 대화형 확인 후에만 진행한다.
- 실제 앱·DB가 사용 중인지 `lsof`와 SingletonLock으로 확인한다. symlink 경로·자료 내부 링크·미정리 SQLite 파일과 지원하지 않는 형식·무결성 오류는 거절한다. SQLite는 읽기 전용이며 [저장 형식 목록](../src/storage/store-formats.ts)을 함께 사용한다. 저장 형식 변환은 업데이트 도구가 하지 않는다.
- 원본 data를 수정하지 않고 설치 폴더의 `누비달 업데이트 백업/날짜-고유값/`에 자료와 manifest·복구 안내를 만든다. 인증 파일·기존 snapshots·설정도 사본에 포함하며 백업 폴더 0700·파일 0600(실행 파일 0700)으로 보호한다. 프로세스용 SingletonCookie·SingletonSocket 링크는 복사하지 않는다.
- 같은 파일 시스템의 백업 위치에 새 앱을 준비하고 서명·전체 파일 목록을 검사한다. data·기존 앱 재확인 후 이전 앱을 백업 안으로 이동하고 새 앱을 원래 위치로 이동한다. 교체 이후에도 이전 앱·원본 자료·종료 상태를 확인한다. 중간 실패는 이전 앱으로 복구하며 자료는 자동 복원·덮어쓰기하지 않는다.
- 새 공개 앱은 `update-guard.ts`가 설치 폴더의 업데이트 잠금을 확인해 저장소 초기화·변환 전에 시작을 막는다. 이전 앱은 이 장치가 없을 수 있어 교체 전후 실행 상태·자료를 다시 확인한다.
- 중단되거나 복구 실패한 교체는 INCOMPLETE·잠금·복구 안내를 남긴다. 정상 완료된 사본도 자동 삭제하지 않는다. 앱 자동 실행·강제 종료·관리자 권한·보안 우회·다운로드·업로드는 수행하지 않는다. 앱을 다시 연 뒤 구버전으로 복구할 때는 당시 앱과 자료를 함께 복구한다.

기본·합성 실패 검사: `npm run build -- --headless` 후 `npm run test:mac-update`. GitHub Linux에서는 순수 로직 검사만 실행하고 실제 Mac 교체 검사는 제외한다.

실제 구버전 ZIP 비교 검사는 공개 앱을 복제한 새 합성 사용자 폴더에서만 실행한다.

```bash
node scripts/test-mac-update-artifact.mjs --artifact /절대경로/새-배포-산출물 --previous /절대경로/이전/nubidal-이전버전-macos-arm64.zip
```

이전 ZIP 옆 release.json과 새 산출물의 검증값을 대조한다. 기존 앱 코드로 만든 이름 있는 아기·타이머의 보존, 동봉 실행 환경의 검사·명시적 확인·업데이트, 원본 자료와 백업 일치, 새 앱 첫 실행·재실행과 같은 버전 재처리를 검사한다. 실제 개인 설치본이나 실제 자료는 사용하지 않는다. 다른 Mac의 다운로드·보안 경고·권한·장기 사용은 별도 검증이다.

### 제작과 검사 도구

`npm run package:mac:release`는 M칩 Mac에서 공개용 새 펫 실행기와 최소 macOS 26 설정으로 묶는다. 기존 사용자 자료를 사용하는 옵션과 혼용하지 못하게 한다.

앱 코드·설치 도구·설치 안내만 허용 목록에 넣고, ZIP·파일 검증값·배포 메타데이터를 만든다. 패키지를 만드는 동작과 외부 업로드는 별개다.

실제 산출물 검사는 `npm run test:mac-release -- --artifact <배포 산출물 폴더의 절대경로>`로 실행한다. 기본 검사만 통과한 것을 ZIP 설치 검사 완료로 표현하지 않는다.

공개 첫 설치 도구는 설치 대상의 기존 앱·파일·심볼릭 링크를 거절하고, 기본 경로 설치 시 공용 Applications의 누비달 앱도 확인한다.

**기존 자료 폴더 존재는 검사하지 않는다.** 자료만 남은 경우의 확인은 INSTALL.md의 별도 절차이며 도구의 자동 차단으로 설명하지 않는다. 설치 도구는 앱만 복사하고 실행·자료 변경을 하지 않는다.

임시 서명과 Apple 공증은 다르며, 현재 공증은 완료되지 않았다. 사용자용 절차는 [INSTALL.md](../INSTALL.md)를 따른다.

<a id="read-section-6"></a>
## 수동 백업과 복원

[pet-backup.mjs](../scripts/pet-backup.mjs)는 `inspect`, `backup`, `verify`, `restore`, `snapshots`, `restore-snapshot` 명령을 제공한다.

실제 자료에 적용하기 전 앱을 정상 종료하고 사용 중이 아닌지 확인한다. 복원은 새 위치에만 만들며 원래 앱·자료를 덮어쓰거나 자동 실행하지 않는다. 자동 자료 사본에는 앱 실행 파일과 로그인 인증자료가 들어 있지 않다.

수동 백업에서도 Google 인증 설정·토큰과 자동 사본 이력은 제외한다. 복원 후 외부 계정·권한이 그대로 이어진다고 보장하지 않는다. 상세 보존 범위는 [저장 결정](ADR-001-local-pet-storage.md)을 따른다.

지원 옵션은 도구의 안내를 확인한다.

<a id="read-section-7"></a>
## 확인 범위

기능별 검사는 `tests/`에 있다. 공개 코드 구성 검사의 실제 실행 결과는 [README의 검사 범위](../README.md#source-checks)에서 확인한다. 기존 배포 시연·설치 검사 기록과 이번 소스 정리 검사를 구분한다.

이번 구성에는 개발자의 개인 기록·원본 요청 문장·옛 비공개 Git 이력을 포함하지 않는다.
