# SupporDuck — 아키텍처 & 코드 리뷰

> 리뷰 기준: 버그 최소화 · 재사용성 · 유지보수성 · 불필요한 복잡성 제거 · 최고의 UX를 위한 탄탄한 아키텍처

---

## 1. 총평 (Executive Summary)

### 잘된 점

| 영역 | 평가 |
|------|------|
| **단일 프로세스 아키텍처** | Vite `configureServer` 플러그인으로 프론트/백엔드를 단일 프로세스에 통합한 것은 이 프로젝트 규모에 매우 적합. 별도 Express 서버 없이도 깔끔하게 동작 |
| **디자인 토큰 시스템** | `tokens.css`에 다크/라이트 테마를 체계적으로 정의. 일관된 시각적 언어를 구현 |
| **에러 분류 체계** | `classify.ts`의 에러 코드 + `retryable` 플래그 패턴은 클라이언트 측 자동 재시도 로직과 잘 맞물림 |
| **폴링 엔진 설계** | `setTimeout` 체이닝 방식으로 동시 실행 방지. `hasPollableWork()` 체크로 불필요한 폴링 자동 중지 |
| **Zustand persist + partialize** | base64 이미지 데이터를 localStorage에서 제외하여 quota 초과 방지 |
| **Rehydration 복구** | 페이지 리로드 시 orphaned 요청을 `failed`로 전환하고, `jobId` 있는 요청은 폴링 재개 |

### 치명적 단점

| 심각도 | 문제 |
|--------|------|
| 🔴 **Critical** | `ImageViewer` 컴포넌트가 **Dead Code** — 어디서도 렌더링되지 않음 |
| 🔴 **Critical** | Path Traversal 취약점 — `/images/` 엔드포인트에서 filename 검증 없음 |
| 🔴 **Critical** | `image-gen.ts`의 JPEG 투명 배경 보정 로직이 **잘못된 조건**을 사용 |
| 🟡 **High** | Gallery ↔ GalleryPopup 간 `entryToView` 변환 로직 **중복** |
| 🟡 **High** | `useParamStore` 전체를 구독하는 `Sidebar` — 모든 파라미터 변경 시 리렌더 |
| 🟡 **High** | `constants.ts`의 `SERVER_PORT = 3333`은 실제로 사용되지 않는 레거시 상수 |
| 🟡 **High** | 테마 토글 버튼이 **기능 없이** 렌더링됨 (UX 기만) |

---

## 2. 아키텍처 / 구조적 문제점

### 2-1. Dead Code: `ImageViewer` 컴포넌트

[ImageCanvas.tsx:142-271](file:///d:/Develop/Duck%20Tape/src/components/canvas/ImageCanvas.tsx#L142-L271)

`ImageViewer`는 `request`, `imageIndex`, `setImageIndex`, `onDismiss`, `onRetry` props를 받지만, **파일 내 어디에서도 `<ImageViewer>`를 렌더링하지 않는다.** `ImageCanvas`는 `galleryView`가 있으면 `GalleryImageViewer`를, 없으면 placeholder를 렌더링할 뿐이다.

약 130줄의 코드, 네비게이션 로직, 다운로드/삭제/재생성 버튼이 전부 죽은 코드다.

> [!WARNING]
> 이 컴포넌트가 의도적으로 남겨둔 것이라면 `// TODO: reconnect when request-based viewing is restored` 주석이라도 있어야 한다. 그렇지 않으면 즉시 삭제하라.

### 2-2. 중복된 변환 로직

`entryToView()` 함수가 두 곳에 **거의 동일하게** 존재한다:

- [Gallery.tsx:12-27](file:///d:/Develop/Duck%20Tape/src/components/sidebar/Gallery.tsx#L12-L27)
- [GalleryPopup.tsx:72-88](file:///d:/Develop/Duck%20Tape/src/components/sidebar/GalleryPopup.tsx#L72-L88)

**제안:** `entryToView`를 `api/client.ts`나 별도 유틸로 추출.

```typescript
// src/api/client.ts (또는 utils/gallery.ts)
export function entryToView(entry: HistoryEntry): GalleryView {
  return {
    filename: entry.filename,
    workspaceId: entry.workspaceId,
    prompt: entry.userPrompt || entry.prompt,
    revisedPrompt: entry.revisedPrompt,
    createdAt: entry.createdAt,
    params: {
      quality: entry.quality,
      size: entry.size,
      mode: (entry.mode === 'direct' ? 'direct' : 'auto') as 'auto' | 'direct',
      model: entry.model,
      background: entry.background ?? undefined,
    },
  }
}
```

### 2-3. Store에 UI 상태가 혼재

`useRequestStore`에 도메인 데이터(`requests`)와 **뷰 상태**(`galleryView`, `galleryEntries`, `selectedId`)가 혼재한다. 갤러리 내비게이션, 선택 상태는 본질적으로 **뷰 레이어 관심사**이다.

현재 `galleryEntries`는 서버에서 로드한 히스토리의 복사본을 통째로 store에 저장하는 구조인데, `navigateGallery`에서만 사용된다. 이 데이터는 `Gallery` 컴포넌트의 로컬 상태 + context나 별도 store(`useGalleryStore`)로 분리하는 것이 더 적절하다.

### 2-4. Format 정보 누락 문제

`image-gen.ts`에서 API 호출 시 `format` 파라미터를 전혀 전달하지 않는다. 클라이언트(`Sidebar.tsx:33`)에서 `outputCompression`의 유무로 format을 **암묵적으로** 추론하고 있다.

```typescript
// Sidebar.tsx:33 — format을 직접 보내지 않고 compression 유무로 판별
const needsCompression = params.format === 'webp' || params.format === 'jpeg'
```

그 결과 `ImageCanvas.tsx:76`에서도 이런 해킹이 발생:
```typescript
const format = params.outputCompression !== undefined ? 'JPEG' : 'PNG'
// WebP인 경우에도 JPEG로 표시됨 — 버그
```

**`format`을 명시적으로 파라미터 체인 전체에 전달해야 한다.**

---

## 3. 코드 레벨 리뷰 & 리팩토링 제안

### 3-1. 🔴 Path Traversal 취약점

[api-plugin.ts:190-221](file:///d:/Develop/Duck%20Tape/src/server/api-plugin.ts#L190-L221)

```typescript
// 현재 코드 — filename에 대한 검증 없음
const filename = parts[1].split('?')[0]
const filepath = getImagePath(workspaceId, filename)
```

`filename`에 `../../etc/passwd` 같은 값이 들어오면 파일시스템 어디든 접근 가능하다. `existsSync`만으로는 방어가 안 된다.

**수정안:**
```typescript
import { resolve, basename } from 'path'

// filename을 basename으로 정규화하여 경로 탈출 방지
const sanitized = basename(filename)
if (sanitized !== filename || filename.includes('..')) {
  json(res, 400, { error: 'Invalid filename' })
  return
}
```

> [!CAUTION]
> 로컬 전용 앱이라 하더라도, 브라우저에서 접근 가능한 HTTP 엔드포인트이므로 SSRF나 로컬 파일 유출에 노출될 수 있다.

### 3-2. 🔴 JPEG 투명 배경 보정 로직 오류

[image-gen.ts:40-43](file:///d:/Develop/Duck%20Tape/src/server/image-gen.ts#L40-L43)

```typescript
// 현재 코드 — 조건이 잘못됨
const resolvedBackground =
  background === 'transparent' && params.outputCompression !== undefined
    ? 'opaque'
    : background
```

`outputCompression !== undefined`는 "JPEG이므로 투명 불가"를 판별하려는 의도지만, **WebP도 `outputCompression`을 가진다.** WebP는 투명 배경을 지원하므로 이 로직은 WebP에서 투명 배경을 잘못 차단한다.

**수정안:** format을 명시적으로 전달받아 판단해야 한다.
```typescript
// format 파라미터를 GenerateParams에 추가
const resolvedBackground =
  background === 'transparent' && format === 'jpeg'
    ? 'opaque'
    : background
```

### 3-3. 🟡 Sidebar의 과도한 store 구독

[Sidebar.tsx:19](file:///d:/Develop/Duck%20Tape/src/components/sidebar/Sidebar.tsx#L19)

```typescript
const params = useParamStore()  // ← 전체 store 구독
```

`quality`, `compression` 등 **어떤** 파라미터가 바뀌어도 `Sidebar` 전체가 리렌더된다. `Sidebar`는 `handleSubmit` 시점에만 파라미터 값이 필요하므로:

**수정안:**
```typescript
// 렌더링에 필요한 것만 구독
const model = useParamStore((s) => s.model)
const setParam = useParamStore((s) => s.setParam)

// submit 시점에 최신 값을 직접 읽기
const handleSubmit = () => {
  const params = useParamStore.getState()
  // ... 나머지 로직
}
```

### 3-4. 🟡 OAuth Proxy 무한 재시작 루프

[oauth-proxy.ts:38-43](file:///d:/Develop/Duck%20Tape/src/server/oauth-proxy.ts#L38-L43)

```typescript
proxyProcess.on('exit', (code) => {
  console.log(`[oauth] Exited (code ${code}), restarting in 5s...`)
  proxyProcess = null
  isReady = false
  setTimeout(() => startOAuthProxy(port), 5000)  // 무한 재시작
})
```

`npx openai-oauth`가 설치되지 않았거나 반복 crash하면 **5초마다 영원히 재시작을 시도한다.** 최소한 재시작 횟수 제한이나 exponential backoff가 필요하다.

**수정안:**
```typescript
let restartCount = 0
const MAX_RESTARTS = 5

proxyProcess.on('exit', (code) => {
  proxyProcess = null
  isReady = false
  restartCount++
  if (restartCount > MAX_RESTARTS) {
    console.error(`[oauth] Too many restarts (${MAX_RESTARTS}), giving up`)
    return
  }
  const delay = Math.min(5000 * Math.pow(2, restartCount - 1), 60000)
  console.log(`[oauth] Exited (code ${code}), restart ${restartCount}/${MAX_RESTARTS} in ${delay / 1000}s`)
  setTimeout(() => startOAuthProxy(port), delay)
})
```

### 3-5. 🟡 `readImageStream`의 `textPrompt` 항상 빈 문자열

[stream-parser.ts:78](file:///d:/Develop/Duck%20Tape/src/server/stream-parser.ts#L78)

```typescript
return { b64: imageB64, usage, webSearchCalls, revisedPrompt, responseId, textPrompt: '' }
```

`textPrompt`는 항상 `''`로 반환되고, 호출자(`image-gen.ts:95`)에서 덮어쓴다:
```typescript
return { ...result, textPrompt }
```

`StreamResult` 타입에 `textPrompt`가 포함되어 있지만, `readImageStream`은 이 값을 알 수 없다. **타입이 실제 책임을 잘못 반영하고 있다.**

**수정안:** `readImageStream`의 반환 타입에서 `textPrompt`를 제거하고, `image-gen.ts`에서 조합하는 것이 정확하다.

```typescript
// stream-parser.ts
export type StreamResult = {
  b64: string | null
  usage: Record<string, unknown> | null
  webSearchCalls: number
  revisedPrompt: string | null
  responseId: string | null
}

// image-gen.ts
export type GenerateResult = StreamResult & { textPrompt: string }
```

### 3-6. 🟡 Workspace 삭제 시 이미지 실제 삭제 미구현

[WorkspaceSelector.tsx:182-195](file:///d:/Develop/Duck%20Tape/src/components/sidebar/WorkspaceSelector.tsx#L182-L195)

`ConfirmDialog`에서 "Delete images too" / "Keep images" 두 버튼을 제공하지만, **두 경우 모두 `deleteWorkspace(id)`만 호출한다.** 서버에 이미지 삭제 API도 없고, 로컬 디렉토리 삭제 로직도 없다.

```typescript
onConfirm={handleDeleteConfirm}     // deleteWorkspace(id)
onCancel={() => {
  if (deleteTarget) deleteWorkspace(deleteTarget)  // 동일하게 deleteWorkspace(id)
  setDeleteTarget(null)
}}
```

사용자에게 선택지를 줬지만 결과가 동일하다 — **UX 기만**.

### 3-7. 🟡 테마 토글 버튼 미구현

[Sidebar.tsx:124-128](file:///d:/Develop/Duck%20Tape/src/components/sidebar/Sidebar.tsx#L124-L128)

```tsx
<button className={styles.themeToggle} type="button" aria-label="Toggle theme">
  ☾
</button>
```

`onClick` 핸들러 없음. `data-theme` 속성을 변경하는 로직이 어디에도 없다. `tokens.css`에 라이트 테마 변수가 정의되어 있지만 전환 수단이 없다.

### 3-8. Reference Images 드롭존 미구현

[Sidebar.tsx:105-112](file:///d:/Develop/Duck%20Tape/src/components/sidebar/Sidebar.tsx#L105-L112)

드래그 앤 드롭 UI를 표시하지만 실제 파일 업로드 핸들러가 없다. `image-gen.ts`는 `references` 파라미터를 받을 준비가 되어 있으나, 클라이언트에서 base64로 변환하여 전달하는 경로가 구현되지 않았다.

---

## 4. 잠재적 버그 및 성능 병목

### 4-1. 🔴 `galleryEntries` 동기화 이슈

[Gallery.tsx:82-85](file:///d:/Develop/Duck%20Tape/src/components/sidebar/Gallery.tsx#L82-L85)

```typescript
const completedCount = requests.filter((r) => r.status === 'completed').length
useEffect(() => {
  void loadEntries()
}, [completedCount, loadEntries])
```

`completedCount`가 변할 때마다 히스토리를 리로드하는데, **요청이 삭제(`dismissRequest`)되어 completed 수가 줄어도 트리거된다.** 불필요한 API 호출 발생.

더 심각한 문제: `loadEntries`가 `setGalleryEntries`를 호출하여 store를 갱신하는데, 이 갱신이 `navigateGallery`의 인덱스 계산과 경합(race)할 수 있다. 사용자가 갤러리를 스크롤하는 도중 새 이미지 생성이 완료되면, entries 배열이 교체되면서 현재 보고 있던 이미지의 인덱스가 어긋난다.

### 4-2. 🟡 `classify.ts`의 과도하게 넓은 매칭

[classify.ts:117](file:///d:/Develop/Duck%20Tape/src/server/classify.ts#L117)

```typescript
if (msg.includes('400') || msg.includes('invalid') || msg.includes('compression') || msg.includes('parameter')) {
  return { code: 'BAD_REQUEST', ... }
}
```

`msg.includes('invalid')`는 `"Invalid authentication"` 같은 Auth 에러도 매칭할 수 있다. 현재 Auth 체크가 위에 있어서 문제가 안 되지만, **에러 메시지에 "invalid"가 포함된 어떤 새로운 에러든 `BAD_REQUEST`로 잘못 분류될 수 있다.**

`msg.includes('400')`도 위험하다 — 에러 메시지 본문에 "400"이 포함되면 (예: "generated 1400 tokens") 오분류된다.

### 4-3. 🟡 Gallery 썸네일 — 원본 이미지 직접 로드

[Gallery.tsx:134](file:///d:/Develop/Duck%20Tape/src/components/sidebar/Gallery.tsx#L134)

```typescript
const thumbUrl = getImageUrl(entry.workspaceId, entry.filename)
```

2K(2048×2048) 이미지를 **70×70px 썸네일로 표시하기 위해 원본 파일을 그대로 로드한다.** 워크스페이스에 이미지가 수십~수백 개가 되면 브라우저 메모리 사용량과 네트워크 부하가 급증한다.

**제안:** 서버에서 썸네일 생성 엔드포인트를 추가하거나, 최소한 `/images/` 엔드포인트에서 `?w=128` 쿼리 파라미터로 리사이즈를 지원.

### 4-4. 🟡 `loadHistory`의 순차적 파일 읽기

[file-storage.ts:111-117](file:///d:/Develop/Duck%20Tape/src/server/file-storage.ts#L111-L117)

```typescript
for (const jf of jsonFiles) {
  try {
    const raw = await readFile(join(dir, jf), 'utf-8')
    entries.push(JSON.parse(raw) as ImageMeta)
  } catch { /* skip */ }
}
```

JSON sidecar 파일을 **하나씩 순차적으로** 읽는다. 파일이 100개를 넘으면 체감 지연이 생긴다.

**수정안:**
```typescript
const entries = (await Promise.all(
  jsonFiles.map(async (jf) => {
    try {
      const raw = await readFile(join(dir, jf), 'utf-8')
      return JSON.parse(raw) as ImageMeta
    } catch { return null }
  }),
)).filter((e): e is ImageMeta => e !== null)
```

### 4-5. 🟡 `processJob`에서 이미지 저장도 순차적

[api-plugin.ts:106-131](file:///d:/Develop/Duck%20Tape/src/server/api-plugin.ts#L106-L131)

`n=4`로 요청 시, `Promise.allSettled`로 병렬 생성은 하지만, 결과를 `for` 루프로 순회하면서 `saveGeneratedImage`를 **순차적으로** 호출한다.

### 4-6. ℹ️ `constants.ts`의 사용되지 않는 상수

[constants.ts:17](file:///d:/Develop/Duck%20Tape/src/server/constants.ts#L17)

```typescript
export const SERVER_PORT = 3333  // 사용처 없음 — 레거시
```

`SIZE_PRESETS`도 서버 코드 어디에서도 import되지 않는다. 클라이언트의 `useParamStore.ts`가 프리셋 값을 독립적으로 정의하고 있다.

### 4-7. ℹ️ `Sidebar.tsx`에서 `prompt` 상태 비영속

프롬프트가 `useState`로 관리되어 페이지 리로드 시 소실된다. 파라미터는 persist되지만 가장 중요한 입력값인 프롬프트가 날아간다. 긴 프롬프트를 작성 중 실수로 새로고침하면 UX에 큰 타격이다.

---

## 5. 개선 우선순위 요약

| 순위 | 항목 | 난이도 | 영향도 |
|------|------|--------|--------|
| 1 | Path Traversal 수정 (`api-plugin.ts`) | 🟢 Low | 🔴 Critical |
| 2 | JPEG 투명 배경 보정 로직 수정 + format 명시 전달 | 🟢 Low | 🔴 Critical |
| 3 | Dead Code 정리 (`ImageViewer`) 또는 재연결 | 🟢 Low | 🟡 High |
| 4 | `entryToView` 중복 제거 | 🟢 Low | 🟡 High |
| 5 | OAuth proxy 재시작 제한 | 🟢 Low | 🟡 High |
| 6 | Sidebar store 구독 최적화 | 🟡 Mid | 🟡 High |
| 7 | `StreamResult` 타입 분리 | 🟢 Low | 🟡 Mid |
| 8 | 워크스페이스 삭제 시 실제 이미지 삭제 구현 | 🟡 Mid | 🟡 High |
| 9 | 테마 토글 구현 또는 버튼 제거 | 🟢 Low | 🟡 Mid |
| 10 | 히스토리 로딩 병렬화 | 🟢 Low | 🟡 Mid |
| 11 | 갤러리 썸네일 최적화 | 🔴 High | 🟡 Mid |
| 12 | 프롬프트 영속화 | 🟢 Low | 🟡 Mid |

---

## 6. 종합 소견

아키텍처의 뼈대는 **탄탄하다.** Vite 단일 프로세스, Zustand per-domain store, SSE 스트림 파싱, 에러 분류 체계 등 핵심 설계 결정은 프로젝트 규모와 요구사항에 적합하다.

그러나 현재 코드는 **"동작하는 프로토타입"에서 "신뢰할 수 있는 제품"으로 넘어가는 경계**에 있다. Dead code(`ImageViewer`), 미구현 UI(테마 토글, Reference Images, 워크스페이스 삭제), 그리고 format 파라미터 누락 같은 문제들은 개별적으로는 사소하지만, 누적되면 코드베이스에 대한 신뢰를 떨어뜨린다.

가장 시급한 것은 **Path Traversal 수정**과 **JPEG 투명 배경 로직 수정**이다. 이 두 가지는 실제 데이터 유출 및 잘못된 API 호출로 이어질 수 있다.
