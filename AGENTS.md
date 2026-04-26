# AGENTS.md — SupporDuck

> AI 에이전트가 이 프로젝트를 이해하고 작업하기 위한 가이드.

## 프로젝트 개요

SupporDuck는 OpenAI 이미지 생성 API(gpt-image-1/2)를 위한 로컬 웹 UI.
OAuth 프록시를 통해 Codex CLI 인증을 재사용하며, 생성된 이미지를 로컬에 저장한다.

## 기술 스택

| 역할       | 기술                                    |
| ---------- | --------------------------------------- |
| Frontend   | React 19, Zustand 5, CSS Modules        |
| Backend    | Vite `configureServer` 훅 (미들웨어)    |
| Build      | Vite 8, TypeScript 6                    |
| Auth       | OAuth proxy (Codex CLI 토큰 재사용)     |

**Express 없음.** API 서버와 프론트엔드가 Vite 하나로 통합됨.

## 디렉토리 구조

```
src/
├── api/            # 클라이언트 API 호출 (client.ts)
├── components/
│   ├── canvas/     # 메인 이미지 뷰어
│   ├── common/     # 공유 컴포넌트
│   └── sidebar/    # 사이드바 (Prompt, Params, Requests, History)
├── hooks/          # 커스텀 React 훅
├── server/         # 서버 로직 (Vite 플러그인에서 실행)
│   ├── api-plugin.ts      # API 라우트 핸들러 (/api/generate, /api/history)
│   ├── classify.ts        # 에러 분류 (RATE_LIMITED, SAFETY_REFUSAL 등)
│   ├── constants.ts       # 포트, 모델, URL 상수
│   ├── file-storage.ts    # 이미지 + JSON 메타데이터 저장/로드
│   ├── image-gen.ts       # OpenAI Responses API 호출
│   ├── oauth-proxy.ts     # OAuth 프록시 자동 시작
│   ├── prompts.ts         # Developer/User 프롬프트 템플릿
│   └── stream-parser.ts   # SSE 스트림 파싱
├── stores/         # Zustand 상태 관리
│   ├── useParamStore.ts    # 생성 파라미터 (quality, size, format 등)
│   ├── useRequestStore.ts  # 요청 큐, 재시도, 병렬 처리
│   └── useWorkspaceStore.ts
├── styles/         # 글로벌 CSS, 디자인 토큰
├── App.tsx
└── main.tsx
```

## 빌드 & 실행

```bash
npm install          # 의존성 설치
npm run dev          # 개발 서버 (http://localhost:5180)
npm run build        # 프로덕션 빌드
npm run lint         # ESLint
```

- **포트**: 5180 (im2-gen 5173과 충돌 방지)
- `npm run dev` 하나로 프론트엔드 + API + OAuth 프록시 모두 시작

## 이미지 저장

- 경로: `~/.supporduck/generated/{workspaceId}/`
- 이미지 파일: `{timestamp}_{random}.{format}`
- 메타데이터: `{filename}.json` (sidecar)
- JSON 필드: prompt, userPrompt, revisedPrompt, mode, quality, size,
  format, background, outputCompression, moderation, model, provider,
  usage, webSearchCalls, responseId, createdAt

## 핵심 아키텍처 결정

### 프롬프트 처리
- `userPrompt`: 사용자 원문
- `prompt`: API에 전송된 가공 텍스트 (prefix + suffix 포함)
- `revisedPrompt`: OpenAI가 자체 수정한 최종 프롬프트
- **Auto 모드**: `RESEARCH_SUFFIX` + `AUTO_PROMPT_FIDELITY_SUFFIX` 추가
- **Direct 모드**: `DIRECT_PROMPT_FIDELITY_SUFFIX`만 추가 (번역/수정 금지)

### 요청 큐 (useRequestStore)
- 최대 병렬: 3개 (`MAX_CONCURRENT`)
- 자동 재시도: 최대 4회 (`MAX_AUTO_RETRIES`), retryable 에러만
- 재시도 간격: 2초

### 에러 분류 (classify.ts)
- 서버 → 에러 코드(RATE_LIMITED, SAFETY_REFUSAL 등) + retryable 플래그
- 클라이언트 → retryable이면 자동 재시도
- `server_error` in SSE stream → SAFETY_REFUSAL (OpenAI가 안전필터를 이렇게 반환)

### 커스텀 사이즈
- 16의 배수, 최소 256px, 최대 8.3MP
- 클라이언트가 `WxH` 문자열로 전송

## 코딩 컨벤션

- **언어**: TypeScript (strict mode)
- **스타일**: CSS Modules (`.module.css`), 디자인 토큰은 `styles/tokens.css`
- **상태 관리**: Zustand (간결한 store, 각 도메인별 분리)
- **서버 코드**: `src/server/` — Vite 플러그인 내에서 실행 (Node.js 환경)
- **임포트**: `.ts` 확장자 명시 (`./file.ts`)
- **함수형**: 클래스 없음, 함수형 컴포넌트 + 훅
- **네이밍**: camelCase (변수/함수), PascalCase (컴포넌트/타입), UPPER_SNAKE (상수)
- **세미콜론**: 없음
- **따옴표**: 작은따옴표 (`'`)
- **들여쓰기**: 스페이스 2칸

## 브랜치

- `develop`: 기본 개발 브랜치
- `main`: 아직 없음 (추후 안정 릴리스용)

## 주의사항

- `server/` 디렉토리가 루트에 남아있지만 **사용하지 않음** (레거시). 실제 서버 코드는 `src/server/`.
- OAuth 프록시는 Codex CLI가 설치 & 로그인된 상태에서만 동작.
- `format=jpeg`일 때 `background=transparent` 불가 — 서버가 자동으로 `opaque`로 교정.
