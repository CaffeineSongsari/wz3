# WZ-3 : 잔열 — RESIDUAL HEAT

> **벽 너머는, 그들 것이다.**
> 상공의 열화상 정찰 드론 `WZ-3`이 내려다보는 마지막 방어선. 벽 하나를 사이에 두고, 네 명의 생존자가 물밀듯 밀려오는 감염자 무리를 막아낸다.

**Play now:** https://caffeinesongsari.github.io/wz3/

W게임즈(W Games)의 싱글 플레이어 브라우저 디펜스 게임입니다. 서버 없이 GitHub Pages에서 바로 실행되며, 모든 그래픽·애니메이션·사운드는 런타임에 절차적으로 생성됩니다.

![WZ-3 : 잔열 타이틀 화면](docs/screenshots/final/01-title-1440.jpg)

![웨이브 7 홍수 — 벽에 몰려든 감염자 무리](docs/screenshots/final/06-horde-wave7-1440.jpg)

## 특징

- **열화상 드론 시점**: 백열 실루엣, 블룸, 스캔라인, 노이즈, HUD 레티클과 월드 마커. 참고 컨셉 샷 `reference.png`의 분위기를 오버헤드 FLIR 화면으로 구현.
- **절차적 실루엣 애니메이션**: Rain World에서 영감을 받은 소프트 바디·2본 IK·비대칭 보행. 기어오기, 절뚝이기, 한 발 도약, 팔로 몸 끌기, 벽 타기, 내려찍기, 움찔거림이 실시간으로 계산됩니다.
- **11종 감염자 + 개체별 변이**: 보행자, 질주자, 포복자, 외팔 포복자, 충체(무지·무족), 도약자, 무완자, 외팔 보행자, 삼각체, 추적자, 파쇄자(브루트). 한 팔/두 팔/한 다리/두 다리/무지/무족 조합과 절단 면이 실루엣에 그대로 드러납니다.
- **벽 하나의 공방전**: 5개 구획으로 나뉜 방벽. 감염자는 기어오르거나, 파쇄자는 벽을 내려찍어 부수거나, 구멍으로 쏟아집니다. 플레이어는 `E`로 부활/수리하며 버팁니다.
- **7개 파동, 총 388개체, 12개 업그레이드**: 파동마다 18 → 28 → 38 → 50 → 62 → 86 → 106개체로 늘어나며, 최종 파동 '홍수'에는 파쇄자 3마리가 포함됩니다. 파동 클리어마다 3장의 강화 카드 중 하나를 선택하고, 최종 파동을 버티면 생존/전선 붕괴 엔딩과 S/A/B/C 등급이 주어집니다. S 등급은 방벽 90% 이상·분대 전원 생존·높은 종합 점수를 모두 만족해야 합니다.
- **풀 합성 사운드**: 외부 음원 없이 Web Audio API로 합성한 총성, 괴물 소리, 벽 붕괴, 궤도 타격, 긴장 고조 앰비언스.
- **제로 런타임 의존성**: 정적 HTML/CSS/ES Modules. 빌드 단계 없음.

## 조작법

| 입력 | 동작 |
|---|---|
| `WASD` / 방향키 | 이동 |
| `Shift` (누르기) | 달리기 |
| 마우스 | 조준 |
| 좌클릭 (누르기) | 사격 |
| `1` / `2` | TR-9 카빈 / BR-12 브리처 |
| `R` | 재장전 |
| `Space` | 밀치기 (전방 호 경직·넉백) |
| `E` (누르기) | 쓰러진 동료 부활 → 주변 방벽 수리 |
| `Q` | 열 미끼 투척 (감염자 유인) |
| `F` | 궤도 열압력 타격 |
| `Esc` / `P` | 일시정지 / 재개 |
| `M` | 음소거 |

## 현장 팁

- 붉은 브래킷이 뜨는 **파쇄자(브루트)**는 미끼를 무시하고 벽을 부숩니다. 보통 사격으로는 내려찍기를 끊을 수 없으니, 가까이서 `Space` 밀치기나 `F` 궤도 타격으로 끊고 카빈·산탄총으로 먼저 녹이세요.
- 벽이 뚫리면 그 구획을 `E`로 25% 이상 수리해 다시 봉쇄할 수 있습니다. 단, 쓰러진 동료가 가까이 있으면 부활이 우선됩니다.
- 무리 한가운데에 `Q` 열 미끼를 던져 시선을 끌고, 그 위에 `F` 궤도 타격을 겹치세요.
- 쓰러진 대원은 시간이 지나면 사망합니다. 세 명 모두 잃으면 전선이 붕괴합니다.
- 업그레이드 중 `supply`만 탄창을 즉시 채워 줍니다. 재장전 타이밍을 관리하세요.

## 로컬 실행

```powershell
# Node.js 20+ (정적 서버 외 런타임 의존성 없음)
node tools/serve.mjs 4173
# http://127.0.0.1:4173/
```

`index.html`을 더블클릭하는 방식(`file://`)은 ES Module 보안 정책 때문에 동작하지 않습니다. 반드시 정적 서버로 실행하세요.

### 테스트

```powershell
npm.cmd test          # 단위/로직 테스트 76개 (Node 내장 test runner)
```

브라우저 QA 스위트(Playwright devDependency, 선택):

```powershell
npm.cmd install
npm.cmd run qa:e2e        # 실제 Chromium E2E (140 체크)
npm.cmd run qa:edge       # 엣지 케이스 (22 체크)
npm.cmd run qa:layout     # 4개 해상도 레이아웃 (124 체크)
npm.cmd run qa:perf       # 60fps/메모리/리스너 누수 (17 체크)
npm.cmd run qa:deploy     # GitHub Pages 하위 경로/상대 경로 (15 체크)
npm.cmd run qa:fullrun    # 실제 브라우저 7파동 완주 봇
npm.cmd run qa:difficulty # 6개 숙련도 프로필 × 5시드 밸런스 시뮬레이션
```

QA 결과와 알려진 비차단 항목은 `docs/QA_REPORT.md`, 요구사항 추적표는 `docs/QA_CHECKLIST.md`에 있습니다. 런타임에는 어떤 npm 패키지도 사용하지 않습니다.

## 스크린샷 더 보기

| | |
|---|---|
| ![웨이브 3 파쇄자](docs/screenshots/final/05-wave3-brute-wall-hit-1440.jpg) | ![방벽 파괴와 수리](docs/screenshots/final/07-brute-breach-repair-1440.jpg) |
| ![분대 부활](docs/screenshots/final/08-squad-down-revive-1440.jpg) | ![업그레이드 카드](docs/screenshots/final/12-upgrade-cards-1440.jpg) |

전체 선택 스크린샷: `docs/screenshots/final/` (18장).

## 저장소 구조

```
index.html               진입점 (DOM HUD/스크린)
styles/                  UI 스타일
src/
  main.js                부트스트랩 + 메인 루프
  core/                  수학, 이벤트 버스, 시드 RNG, 입력
  game/                  config, game(시뮬레이션), infected(AI), rig(절차적 실루엣)
  render/                열화상 배경, FX, 렌더러
  audio/                 Web Audio 합성 엔진
  ui/                    HUD/스크린 바인딩
assets/fonts/            OFL 라이선스 폰트 (Barlow Condensed, IBM Plex Mono)
docs/                    기획·아트·아키텍처·QA 문서 및 스크린샷
tests/                   단위/브라우저 테스트
tools/                   정적 서버 및 QA 도구
```

## 개발/배포

- 브랜치 `main`의 루트가 그대로 GitHub Pages(`https://caffeinesongsari.github.io/wz3/`)로 배포됩니다. 빌드 산출물 폴더가 없습니다.
- 배포 후 캐시 이슈가 있으면 강력 새로고침(`Ctrl+Shift+R`)을 사용하세요.

## 크레딧

- 기획·아트 디렉션·개발·QA: W게임즈 내부 프로젝트 팀 (Design, Gameplay, Creature AI, Procedural Rig, Visual/Thermal, UI/UX, Audio, Integration, QA)
- 절차적 애니메이션에서 영감을 받은 작품: *Rain World* (Videocult) — 코드/에셋 차용 없음, 조형 철학만 참고.
- 폰트: `assets/fonts/` 내 OFL 라이선스 파일 참조.
- 컨셉 레퍼런스: `reference.png` (사용자 제공).
