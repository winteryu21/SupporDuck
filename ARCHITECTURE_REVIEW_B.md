# SupporDuck Architecture & Code Review

검토일: 2026-04-27  
범위: 현재 워크스페이스의 `src/`, Vite/TypeScript/ESLint 설정, 단일 프로세스 API 플러그인 구조

## 1. 총평 (Executive Summary)

SupporDuck의 방향성은 좋습니다. Vite dev server 하나에 React UI와 로컬 API를 통합한 구조는 로컬 우선 이미지 생성 도구에 잘 맞고, `src/server/`와 `src/stores/`로 책임을 나누려는 의도도 명확합니다. 이미지 파일과 JSON sidecar를 함께 저장하는 방식은 감사 가능성과 재현성 측면에서 장점이 큽니다.

다만 이 리뷰는 "현재 happy path가 전혀 동작하지 않는다"는 뜻이 아닙니다. 이미지 생성, 완료 목록 클릭을 통한 뷰어, 갤러리 탐색 같은 핵심 사용 흐름은 현재 구현으로도 동작할 수 있습니다. 문제는 빌드/타입 검증 기준선, 옵션 파이프라인 일관성, 자동 선택 상태 모델, 로컬 파일 경로 방어처럼 제품을 오래 안정적으로 유지하는 데 필요한 경계가 약하다는 점입니다.

가장 치명적인 단점은 다음입니다.

1. **현재 빌드가 실패합니다.** `tsconfig.json`의 TypeScript 6 deprecation과 미사용 코드 때문에 `npm run build`가 통과하지 않습니다.
2. **포맷 파이프라인이 끊겨 있습니다.** UI에는 PNG/WebP/JPEG가 있지만 요청 타입, 서버 API 호출, 저장 메타데이터, 갤러리 표시가 서로 다른 기준을 씁니다.
3. **생성 완료 후 자동 표시 UX가 취약합니다.** 완료 목록 클릭과 갤러리 선택은 동작할 수 있지만, `selectedId`와 `galleryView`가 분리되어 생성 직후/워크스페이스 전환 시 표시 상태가 일관되지 않을 수 있습니다.
4. **파일 경로 입력 검증이 없습니다.** `workspaceId`와 `filename`을 검증 없이 `path.join()`에 넣어 로컬 파일 서빙/저장 경계가 약합니다.
5. **큐 동시성이 설계 문서와 다릅니다.** 문서상 최대 병렬 3인데 실제 클라이언트는 6개 요청, 서버는 각 요청마다 최대 8개 이미지를 동시에 생성해 최대 48개 upstream 호출까지 열 수 있습니다.

## 2. 주요 발견 사항

### Critical 1. 빌드가 통과하지 않음

근거:

- `tsconfig.json:26`의 `baseUrl`이 TypeScript 6에서 deprecation error를 냅니다.
- `src/components/canvas/ImageCanvas.tsx:1`, `src/components/canvas/ImageCanvas.tsx:142`, `src/stores/useRequestStore.ts:7`의 미사용 import/함수/상수 때문에 `noUnusedLocals`가 실패합니다.
- `npm run build` 결과: `TS5101: Option 'baseUrl' is deprecated...`
- `npx tsc --noEmit --ignoreDeprecations 6.0` 결과: `useState`, `useCallback`, `ImageViewer`, `RETRY_DELAY_MS` 미사용 오류.

영향:

- 배포 산출물을 만들 수 없습니다.
- CI가 생기면 첫 단계에서 막힙니다.
- dead code가 실제 UX 결함을 가리고 있습니다. 특히 `ImageViewer`가 미사용인 것은 캔버스 표시 흐름이 끊긴 증거입니다.

권장 수정:

```jsonc
// tsconfig.json
{
  "compilerOptions": {
    // "baseUrl": "." 제거: 현재 path alias를 쓰지 않으므로 불필요합니다.
    "target": "es2023"
  }
}
```

그리고 `ImageCanvas`에서 실제로 `ImageViewer`를 다시 연결하거나, 사용하지 않을 계획이면 삭제해야 합니다. 현재 상태에서는 다시 연결하는 것이 맞습니다.

```tsx
// src/components/canvas/ImageCanvas.tsx
export function ImageCanvas() {
  const {
    galleryView,
    selectedId,
    requests,
    dismissRequest,
    retryRequest,
  } = useRequestStore()

  const [imageIndex, setImageIndex] = useState(0)
  const selectedRequest = selectedId
    ? requests.find((r) => r.id === selectedId)
    : null

  if (galleryView) return <GalleryImageViewer view={galleryView} />

  if (selectedRequest?.status === 'completed' && selectedRequest.images.length > 0) {
    return (
      <ImageViewer
        request={selectedRequest}
        imageIndex={imageIndex}
        setImageIndex={setImageIndex}
        onDismiss={() => dismissRequest(selectedRequest.id)}
        onRetry={() => retryRequest(selectedRequest.id)}
      />
    )
  }

  return <EmptyCanvas />
}
```

### Critical 2. 출력 포맷 선택이 실제 생성/저장에 반영되지 않음

근거:

- UI 상태에는 `format`이 있습니다: `src/stores/useParamStore.ts:64`, 기본값은 `src/stores/useParamStore.ts:84`.
- `Sidebar`가 `addRequest()`로 넘기는 params에는 `format`이 없습니다: `src/components/sidebar/Sidebar.tsx:34-43`.
- API 타입에도 `format`이 없습니다: `src/api/client.ts:1-14`.
- 서버 `GenerateParams`에도 `format`이 없습니다: `src/server/image-gen.ts:10-20`.
- 저장 계층은 `opts.format ?? 'png'`로 항상 PNG 파일명을 만듭니다: `src/server/file-storage.ts:66`.
- 캔버스는 `outputCompression !== undefined`이면 무조건 JPEG로 표시합니다: `src/components/canvas/ImageCanvas.tsx:76`, `src/components/canvas/ImageCanvas.tsx:194`.
- `image-gen.ts:40-43`은 `outputCompression`이 있으면 JPEG라고 가정해 `transparent`를 `opaque`로 바꿉니다. WebP는 투명 배경을 지원하므로 이 로직은 잘못된 추상화입니다.

영향:

- 사용자가 WebP/JPEG를 선택해도 실제 파일은 PNG로 저장될 가능성이 큽니다.
- WebP + transparent 조합이 부당하게 opaque로 바뀝니다.
- 히스토리와 캔버스 메타데이터가 실제 파일과 다르게 보일 수 있습니다.
- UX 신뢰도가 크게 떨어집니다. 생성 도구에서 "내가 고른 옵션대로 생성됐는가"는 핵심 경험입니다.

권장 수정:

포맷을 단일 파이프라인으로 올리고, `outputCompression`으로 포맷을 추론하지 않아야 합니다.

```ts
// src/api/client.ts
export type OutputFormat = 'png' | 'webp' | 'jpeg'

export type GenerateRequest = {
  prompt: string
  quality?: string
  size?: string
  moderation?: string
  model?: string
  mode?: 'auto' | 'direct'
  references?: string[]
  format?: OutputFormat
  background?: string
  outputCompression?: number
  n?: number
  workspaceId?: string | null
  requestId?: string
}
```

```tsx
// src/components/sidebar/Sidebar.tsx
addRequest(prompt.trim(), activeId, {
  quality: params.quality,
  size: resolvedSize,
  moderation: params.moderation,
  mode: params.mode,
  format: params.format as 'png' | 'webp' | 'jpeg',
  background: params.format === 'jpeg' && params.background === 'transparent'
    ? 'opaque'
    : params.background,
  ...(needsCompression && { outputCompression: params.outputCompression }),
  n: params.n,
  model: params.model,
})
```

```ts
// src/server/image-gen.ts
export type GenerateParams = {
  prompt: string
  quality?: string
  size?: string
  moderation?: string
  model?: string
  mode?: 'auto' | 'direct'
  references?: string[]
  format?: 'png' | 'webp' | 'jpeg'
  background?: string
  outputCompression?: number
}

const format = params.format ?? 'png'
const resolvedBackground =
  format === 'jpeg' && background === 'transparent'
    ? 'opaque'
    : background

const tools = [
  { type: 'web_search' as const },
  {
    type: 'image_generation' as const,
    quality,
    size,
    moderation,
    output_format: format,
    ...(resolvedBackground && resolvedBackground !== 'auto'
      ? { background: resolvedBackground }
      : {}),
    ...(format !== 'png' && outputCompression !== undefined
      ? { output_compression: outputCompression }
      : {}),
  },
]
```

```ts
// src/server/api-plugin.ts
const {
  prompt, quality, size, moderation, model, mode,
  references, background, outputCompression, format, n, workspaceId,
} = body

const result = await generateImage({
  prompt: prompt as string,
  quality: quality as string,
  size: size as string,
  moderation: moderation as string,
  model: model as string,
  mode: mode as 'auto' | 'direct',
  references: references as string[],
  format: format as 'png' | 'webp' | 'jpeg',
  background: background as string,
  outputCompression: outputCompression as number,
})

await saveGeneratedImage(result.b64, {
  format: (format as string) ?? 'png',
  // ...
})
```

### Critical 3. 생성 완료 후 자동 선택/표시 흐름이 불안정함

근거:

- 완료 시 store는 `selectedId`를 설정합니다: `src/stores/useRequestStore.ts:146-154`.
- `ImageCanvas`는 `galleryView`만 우선 렌더링하고, `selectedId`/`requests` 기반 viewer 흐름은 현재 연결되어 있지 않습니다: `src/components/canvas/ImageCanvas.tsx:35-43`.
- 실제 request viewer인 `ImageViewer`는 정의만 있고 사용되지 않습니다: `src/components/canvas/ImageCanvas.tsx:142`.
- `Gallery`의 완료 후 reload effect는 `autoSelectLatest`를 호출하지 않습니다: `src/components/sidebar/Gallery.tsx:81-85`.

영향:

- 사용자는 완료 목록 클릭이나 갤러리 선택으로 이미지를 볼 수 있습니다.
- 다만 Generate 성공 직후 최신 결과가 자동으로 보인다는 UX invariant가 코드상 보장되지 않습니다.
- "최고의 UX" 목표에서는 이 자동 선택 흐름이 명확해야 합니다.
- `selectedId`라는 상태가 존재하지만 렌더링 계층에서 소비되지 않아 상태 모델이 불명확합니다.

권장 방향:

- `ImageCanvas`의 우선순위를 명확히 정의합니다.
  1. `galleryView`가 있으면 갤러리 이미지 표시
  2. `selectedId`가 완료 request를 가리키면 request image viewer 표시
  3. 그 외 placeholder
- 또는 `selectedId`를 제거하고 완료 시 즉시 `galleryView`를 설정합니다. 다만 생성 직후에는 갤러리 히스토리 reload 타이밍이 있으므로 request 기반 viewer를 살리는 편이 더 자연스럽습니다.

### Critical 4. 파일 저장/서빙 경로 검증 부재

근거:

- `workspaceId`를 그대로 `join(BASE_DIR, workspaceId ?? '_scratchpad')`에 넣습니다: `src/server/file-storage.ts:11-13`.
- `/images/{workspaceId}/{filename}` 라우트에서 `workspaceId`를 `decodeURIComponent()` 후 그대로 사용합니다: `src/server/api-plugin.ts:193-208`.
- `/api/history/image`도 query의 `workspaceId`, `filename`을 그대로 `getImagePath()`에 넘깁니다: `src/server/api-plugin.ts:285-293`.
- `saveGeneratedImage()`도 body의 `workspaceId`를 검증하지 않고 디렉터리 생성에 사용합니다: `src/server/file-storage.ts:63-64`.

영향:

- 로컬 앱이라도 브라우저에서 접근 가능한 HTTP API입니다. 악성 페이지, 사용자의 실수, 또는 같은 머신의 다른 프로세스가 경로 조작 입력을 보낼 수 있습니다.
- `workspaceId`에 `..` 또는 인코딩된 슬래시가 들어가면 `~/.supporduck/generated` 밖의 경로로 조합될 수 있습니다.
- 이미지 파일 읽기/저장 경계가 무너집니다.

권장 수정:

`workspaceId`와 `filename`을 모두 allow-list로 제한하고, 최종 resolved path가 base directory 내부인지 검증해야 합니다.

```ts
// src/server/file-storage.ts
import { basename, join, resolve, sep } from 'path'

const BASE_DIR = resolve(homedir(), '.supporduck', 'generated')
const WORKSPACE_ID_RE = /^ws_[a-z0-9_]+$/i
const FILENAME_RE = /^\d+_[a-f0-9]{8}\.(png|webp|jpe?g)$/i

function assertInsideBase(pathname: string): string {
  const resolved = resolve(pathname)
  const basePrefix = BASE_DIR.endsWith(sep) ? BASE_DIR : `${BASE_DIR}${sep}`
  if (resolved !== BASE_DIR && !resolved.startsWith(basePrefix)) {
    throw new Error('Resolved path escapes generated image directory')
  }
  return resolved
}

function normalizeWorkspaceId(workspaceId: string | null): string {
  if (workspaceId === null || workspaceId === '_scratchpad') return '_scratchpad'
  if (!WORKSPACE_ID_RE.test(workspaceId)) throw new Error('Invalid workspaceId')
  return workspaceId
}

function getWorkspaceDir(workspaceId: string | null): string {
  return assertInsideBase(join(BASE_DIR, normalizeWorkspaceId(workspaceId)))
}

export function getImagePath(workspaceId: string | null, filename: string): string {
  const safeFilename = basename(filename)
  if (!FILENAME_RE.test(safeFilename)) throw new Error('Invalid filename')
  return assertInsideBase(join(getWorkspaceDir(workspaceId), safeFilename))
}
```

API 레이어는 이 에러를 400으로 내려야 합니다.

```ts
try {
  const filepath = getImagePath(workspaceId, filename)
  if (!existsSync(filepath)) return json(res, 404, { error: 'Image not found' })
  createReadStream(filepath).pipe(res)
} catch {
  json(res, 400, { error: 'Invalid image path' })
}
```

### High 1. 서버 입력 검증이 거의 없음

근거:

- `readBody()`는 `Record<string, unknown>`을 반환하지만 이후 대부분 `as string`, `as string[]`, `as number`로 단언합니다: `src/server/api-plugin.ts:78-101`.
- `references`가 배열인지 확인하지 않고 `image-gen.ts`에서 `.map()`을 호출합니다: `src/server/image-gen.ts:61-66`.
- `quality`, `size`, `moderation`, `model`, `background`, `outputCompression`의 허용값/범위를 서버에서 검증하지 않습니다.
- request body 크기 제한도 없습니다: `src/server/api-plugin.ts:45-58`.

영향:

- 잘못된 클라이언트 상태나 직접 API 호출이 upstream 400/500으로 흘러가며, 사용자는 불명확한 오류를 봅니다.
- reference image base64가 커지면 단일 요청으로 메모리를 크게 사용할 수 있습니다.
- 타입스크립트의 strict mode 이점이 API 경계에서 사라집니다.

권장 수정:

작은 수동 파서를 두고 서버 경계에서 내부 타입을 확정해야 합니다. 이 프로젝트 규모에서는 Zod 같은 새 의존성을 추가하지 않고도 충분합니다.

```ts
type ParsedGenerateBody = {
  prompt: string
  quality: 'auto' | 'low' | 'medium' | 'high'
  size: string
  moderation: 'auto' | 'low'
  model: string
  mode: 'auto' | 'direct'
  references: string[]
  format: 'png' | 'webp' | 'jpeg'
  background: 'auto' | 'transparent' | 'opaque'
  outputCompression: number | null
  n: number
  workspaceId: string | null
  requestId: string | null
}

function parseGenerateBody(body: Record<string, unknown>): ParsedGenerateBody {
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
  if (!prompt) throw new ClientError(400, 'Prompt is required')

  const n = Number.isInteger(body.n) ? Number(body.n) : Number.parseInt(String(body.n ?? 1), 10)
  const count = Math.min(Math.max(Number.isFinite(n) ? n : 1, 1), 8)

  const references = Array.isArray(body.references)
    ? body.references.filter((v): v is string => typeof v === 'string')
    : []

  return {
    prompt,
    quality: parseEnum(body.quality, ['auto', 'low', 'medium', 'high'], 'auto'),
    size: typeof body.size === 'string' ? body.size : 'auto',
    moderation: parseEnum(body.moderation, ['auto', 'low'], 'auto'),
    model: typeof body.model === 'string' ? body.model : DEFAULT_MODEL,
    mode: parseEnum(body.mode, ['auto', 'direct'], 'auto'),
    references,
    format: parseEnum(body.format, ['png', 'webp', 'jpeg'], 'png'),
    background: parseEnum(body.background, ['auto', 'transparent', 'opaque'], 'auto'),
    outputCompression: typeof body.outputCompression === 'number'
      ? Math.min(100, Math.max(25, body.outputCompression))
      : null,
    n: count,
    workspaceId: typeof body.workspaceId === 'string' ? body.workspaceId : null,
    requestId: typeof body.requestId === 'string' ? body.requestId : null,
  }
}
```

### High 2. 큐 동시성 정책이 설계와 다르고 upstream 부하가 큼

근거:

- 설계 문서에는 `MAX_CONCURRENT = 3`이라고 되어 있습니다.
- 실제 클라이언트는 `MAX_CONCURRENT = 6`입니다: `src/stores/useRequestStore.ts:5`.
- 서버는 한 request 안의 `n`개 이미지를 `Promise.allSettled()`로 동시에 생성합니다: `src/server/api-plugin.ts:89-103`.
- `n`은 최대 8입니다: `src/server/api-plugin.ts:83`, `src/components/sidebar/ParamPanel.tsx:165-166`.

영향:

- 최악의 경우 6개 request * 8개 image = 48개 upstream image generation 호출이 동시에 시작됩니다.
- rate limit, OAuth proxy 불안정, 브라우저 poll 지연, 로컬 CPU/메모리 압박이 동시에 발생합니다.
- "부분 성공" UX는 있지만 동시성 제어가 없으므로 부분 실패를 스스로 유발할 수 있습니다.

권장 방향:

- 클라이언트 request concurrency는 문서대로 3으로 맞춥니다.
- 서버에는 이미지 단위 semaphore를 둬 전체 upstream 호출 수를 제한합니다.
- `n`개는 병렬이 아니라 제한된 pool에서 처리합니다.

```ts
const MAX_UPSTREAM_GENERATIONS = 3
let activeGenerations = 0
const waiters: Array<() => void> = []

async function withGenerationSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeGenerations >= MAX_UPSTREAM_GENERATIONS) {
    await new Promise<void>((resolve) => waiters.push(resolve))
  }

  activeGenerations += 1
  try {
    return await fn()
  } finally {
    activeGenerations -= 1
    waiters.shift()?.()
  }
}
```

```ts
const results = await Promise.allSettled(
  Array.from({ length: count }, () =>
    withGenerationSlot(() => generateImage(parsed)),
  ),
)
```

### High 3. 워크스페이스 전환과 갤러리 선택 상태가 서로 분리되어 오래된 이미지를 보여줄 수 있음

근거:

- `WorkspaceStore.setActiveId()`는 workspace만 변경하고 request/gallery selection을 초기화하지 않습니다: `src/stores/useWorkspaceStore.ts:42-52`.
- `ImageCanvas`는 `galleryView`가 있으면 active workspace와 관계없이 즉시 렌더링합니다: `src/components/canvas/ImageCanvas.tsx:40-43`.
- `Gallery.autoSelectLatest()`는 기존 `galleryView`가 있으면 새 workspace의 최신 이미지를 선택하지 않습니다: `src/components/sidebar/Gallery.tsx:69-74`.

영향:

- 사용자가 워크스페이스를 바꿨는데 이전 워크스페이스 이미지가 메인 캔버스에 남을 수 있습니다.
- 로컬 파일 저장은 workspace별로 나뉘지만 UI selection은 workspace 경계를 존중하지 않습니다.

권장 수정:

스토어 간 직접 import로 결합하지 말고, App 레벨에서 workspace 변경을 관찰해 selection을 정리하는 hook을 둡니다.

```tsx
// src/App.tsx
function useClearSelectionOnWorkspaceChange() {
  const activeId = useWorkspaceStore((s) => s.activeId)
  const setGalleryView = useRequestStore((s) => s.setGalleryView)
  const selectRequest = useRequestStore((s) => s.selectRequest)

  useEffect(() => {
    setGalleryView(null)
    selectRequest(null)
  }, [activeId, setGalleryView, selectRequest])
}
```

다만 `setGalleryView(null)`이 내부에서 `selectedId: null`까지 설정하도록 이미 되어 있으므로 API를 더 명확히 하려면 `clearSelection()` 액션 하나를 추가하는 편이 낫습니다.

### High 4. 워크스페이스 삭제 UX가 실제 동작과 다름

근거:

- 삭제 확인 모달은 `confirmLabel="Delete images too"`, `cancelLabel="Keep images"`를 표시합니다: `src/components/sidebar/WorkspaceSelector.tsx:181-186`.
- 그러나 `onConfirm`은 `deleteWorkspace(deleteTarget)`만 호출합니다: `src/components/sidebar/WorkspaceSelector.tsx:186`, `src/components/sidebar/WorkspaceSelector.tsx:69-74`.
- `onCancel`도 `deleteWorkspace(deleteTarget)`를 호출합니다: `src/components/sidebar/WorkspaceSelector.tsx:187-190`.
- 서버에는 workspace 이미지 삭제 API가 없습니다.

영향:

- "이미지도 삭제"를 눌러도 디스크 파일은 삭제되지 않습니다.
- "이미지는 유지"를 눌러도 workspace 목록에서는 사라지므로 UI에서 접근하기 어려운 고아 파일이 생깁니다.
- 사용자에게 데이터 삭제 의미를 잘못 전달합니다.

권장 방향:

- 로컬 파일 삭제가 필요하면 `DELETE /api/workspaces/:id/images` 같은 API를 Vite plugin에 추가합니다.
- keep images를 지원하려면 workspace registry와 history 접근 방식을 다시 설계해야 합니다. 단순하게 가려면 "Delete workspace from list"와 "Delete workspace and images" 중 하나만 지원하는 것이 낫습니다.

### Medium 1. `/api/history/image` 라우트 판별이 Vite/Connect mount path와 맞지 않을 가능성이 큼

근거:

- middleware가 `/api/history`에 mount됩니다: `src/server/api-plugin.ts:278`.
- 내부에서 `url.pathname === '/api/history/image'`를 검사합니다: `src/server/api-plugin.ts:284`.
- Connect 계열 middleware는 mount prefix를 제거한 `req.url`을 handler에 넘기는 패턴을 씁니다. 같은 파일의 `/images` 라우트 주석도 mount path 기준 상대 URL을 전제로 합니다: `src/server/api-plugin.ts:190-193`.

영향:

- `/api/history/image?...`가 내부에서는 `/image?...`로 보이면 해당 분기가 실행되지 않고 일반 history load로 떨어집니다.
- 현재 UI는 `/images`를 쓰므로 당장 표면화되지 않을 수 있지만, dead route가 생깁니다.

권장 수정:

```ts
const url = new URL(req.url ?? '/', `http://${req.headers.host}`)

// mounted at /api/history, so req.url is likely /image?... here
if (url.pathname === '/image') {
  // serve image
}
```

더 낫게는 `/api/history`와 `/api/history/image`를 별도 middleware로 분리합니다.

### Medium 2. OAuth proxy 수명주기 제어가 불완전함

근거:

- `startOAuthProxy()`는 Vite server 시작 시 호출됩니다: `src/server/api-plugin.ts:183-185`.
- child process exit 시 항상 5초 뒤 재시작합니다: `src/server/oauth-proxy.ts:38-43`.
- `stopOAuthProxy()`는 있지만 Vite server close에 연결되어 있지 않습니다: `src/server/oauth-proxy.ts:52-58`.
- `isOAuthReady()`도 실제 generation 전에 사용되지 않습니다: `src/server/oauth-proxy.ts:47-49`, `src/server/image-gen.ts:71`.

영향:

- 개발 서버 종료 후에도 재시작 타이머가 남거나 proxy process가 기대와 다르게 살아남을 수 있습니다.
- proxy 준비 전 generation 요청은 더 친절한 503 대신 fetch 실패로 흘러갈 수 있습니다.

권장 수정:

```ts
// src/server/api-plugin.ts
configureServer(server) {
  startOAuthProxy(OAUTH_PROXY_PORT)

  server.httpServer?.once('close', () => {
    stopOAuthProxy()
  })
}
```

`stopOAuthProxy()`가 호출된 정상 종료와 비정상 종료를 구분해 자동 재시작을 막는 플래그도 필요합니다.

### Medium 3. 히스토리 로딩은 전체 JSON을 매번 순차적으로 읽음

근거:

- `loadHistory()`가 디렉터리의 모든 `.json` 파일을 순차적으로 읽고 파싱합니다: `src/server/file-storage.ts:107-120`.
- `Gallery`는 workspace 변경과 completed count 변경 시 히스토리를 다시 로드합니다: `src/components/sidebar/Gallery.tsx:76-85`.
- `GalleryPopup`도 별도로 히스토리를 다시 로드합니다: `src/components/sidebar/GalleryPopup.tsx:28-43`.

영향:

- 이미지가 수백~수천 장이 되면 사이드바 갤러리와 팝업 열기가 느려집니다.
- 동일 데이터를 여러 컴포넌트가 중복 fetch합니다.

권장 방향:

- `loadHistory(workspaceId, { limit, cursor })` 형태의 페이지네이션을 추가합니다.
- 사이드바는 최신 20~50개만 로드하고, 팝업은 페이지네이션/가상 스크롤을 씁니다.
- 서버는 JSON sidecar 전체 파싱 대신 작은 index 파일을 유지할 수 있습니다. 단, 지금 단계에서는 `limit` 추가가 더 간단하고 효과적입니다.

### Medium 4. Reference Images UI가 기능처럼 보이지만 동작하지 않음

근거:

- `Sidebar`에 "Reference Images" dropzone이 렌더링됩니다: `src/components/sidebar/Sidebar.tsx:105-111`.
- 파일 input, drag handler, 상태 저장, `references` 전달이 없습니다.
- 서버와 API 타입은 `references`를 받을 수 있습니다: `src/api/client.ts:8`, `src/server/image-gen.ts:17`.

영향:

- 사용자가 업로드 가능하다고 기대하지만 실제 기능은 없습니다.
- UX 신뢰도를 떨어뜨리는 대표적인 dead control입니다.

권장 방향:

- 당장 구현하지 않을 기능이면 UI에서 제거합니다.
- 구현할 기능이면 `useReferenceStore` 또는 `useParamStore`에 reference image 상태를 두고, 파일 크기/개수 제한과 썸네일/삭제 UI를 함께 제공합니다.

### Medium 5. Workspace `imageCount`가 갱신되지 않음

근거:

- `Workspace`에는 `imageCount`가 있습니다: `src/stores/useWorkspaceStore.ts:9`.
- 생성 완료, 히스토리 로드, workspace 전환 어느 곳에서도 증가/재계산하지 않습니다.
- UI는 값을 표시합니다: `src/components/sidebar/WorkspaceSelector.tsx:128`.

영향:

- 모든 workspace count가 계속 0으로 보입니다.
- 사용자는 workspace에 이미지가 있는지 목록에서 판단할 수 없습니다.

권장 방향:

- 단순히 제거하거나, `apiLoadHistory()` 결과로 count를 재계산합니다.
- 더 정확하게 하려면 server에 `GET /api/workspaces/summary`를 둬 workspace별 파일 개수를 반환합니다.

### Low 1. 코드/문서 상수 불일치

근거:

- 설계 문서의 Vite port는 5180입니다.
- `vite.config.ts:8`은 5180을 하드코딩합니다.
- `src/server/constants.ts:17`에는 `SERVER_PORT = 3333`이 있지만 사용되지 않습니다.
- `SIZE_PRESETS`도 현재 사용되지 않습니다: `src/server/constants.ts:1-13`.

영향:

- "상수에서 포트를 관리한다"는 규칙과 실제 구현이 다릅니다.
- 새 개발자가 어떤 값이 진짜인지 혼동합니다.

권장 수정:

- `VITE_DEV_PORT = 5180`을 constants로 옮기거나, Vite config만 single source로 인정하고 unused constant를 제거합니다.
- 사용하지 않는 `SIZE_PRESETS`는 제거합니다. client가 직접 `WxH`를 보내는 결정과도 맞지 않습니다.

### Low 2. Persisted request 상태가 오래 남아 UX를 방해할 수 있음

근거:

- request store는 `selectedId`와 requests를 localStorage에 저장합니다: `src/stores/useRequestStore.ts:357-371`.
- rehydrate 시 queued/submitting/orphan generating만 정리하고, 오래된 completed/failed request는 계속 남습니다: `src/stores/useRequestStore.ts:372-399`.

영향:

- 장기간 사용 시 localStorage와 request list가 계속 커집니다.
- 실제 원본 이미지는 디스크 히스토리에 있으므로 completed request 전체를 영구 보존할 필요가 낮습니다.

권장 방향:

- request queue는 "최근 세션 작업 상태"로 제한하고, 영구 히스토리는 파일 저장소를 source of truth로 둡니다.
- completed/failed request는 최근 N개 또는 최근 며칠만 persist합니다.

## 3. 아키텍처/구조적 문제점

### 3.1 API 경계 타입이 약함

클라이언트 타입과 서버 타입이 독립적으로 흩어져 있습니다.

- client request: `src/api/client.ts`
- request store params: `src/stores/useRequestStore.ts`
- param store values: `src/stores/useParamStore.ts`
- server generate params: `src/server/image-gen.ts`
- save metadata: `src/server/file-storage.ts`

이 구조 자체는 작은 앱에서 허용되지만, 현재처럼 `format` 하나가 누락되면 UI, API, server, storage, gallery가 모두 서로 다르게 행동합니다.

권장 구조:

- `src/shared/generation-types.ts`를 두고 browser/server 모두 import 가능한 순수 타입과 enum을 둡니다.
- server-only 모듈은 `src/server/`에 유지하되, request/metadata schema는 공유합니다.
- 저장 metadata 타입과 client `HistoryEntry` 타입을 따로 복사하지 말고 공유 DTO를 만듭니다.

예:

```ts
// src/shared/generation-types.ts
export const OUTPUT_FORMATS = ['png', 'webp', 'jpeg'] as const
export type OutputFormat = typeof OUTPUT_FORMATS[number]

export const BACKGROUNDS = ['auto', 'transparent', 'opaque'] as const
export type Background = typeof BACKGROUNDS[number]

export type GenerationParams = {
  quality: 'auto' | 'low' | 'medium' | 'high'
  size: string
  format: OutputFormat
  background: Background
  moderation: 'auto' | 'low'
  mode: 'auto' | 'direct'
  model: string
  n: number
  outputCompression?: number
}
```

### 3.2 Selection 상태 모델이 분산됨

현재 selection은 최소 세 가지로 나뉩니다.

- `selectedId`: request list selection
- `galleryView`: gallery/history selection
- `activeId`: workspace selection

하지만 이들 사이의 invariant가 없습니다. 예를 들어 active workspace가 바뀌어도 galleryView는 그대로 남습니다. request가 완료되어 selectedId가 잡혀도 canvas는 selectedId를 읽지 않습니다.

권장 구조:

- `useRequestStore`에 `selection` union을 둡니다.

```ts
type CanvasSelection =
  | { type: 'none' }
  | { type: 'request'; requestId: string; imageIndex: number }
  | { type: 'history'; workspaceId: string | null; filename: string }
```

이렇게 하면 "캔버스가 무엇을 보여줘야 하는가"가 한 필드로 결정됩니다. 현재처럼 `selectedId`와 `galleryView`가 서로 경쟁하는 구조보다 버그가 줄어듭니다.

### 3.3 서버 플러그인이 라우팅, job queue, 파일 서빙, validation, background worker를 모두 가짐

`api-plugin.ts`가 너무 많은 책임을 갖고 있습니다.

- job map/TTL 관리
- body parsing
- image static serving
- generation orchestration
- history API
- error classification 적용

프로젝트 규모상 Express를 추가할 필요는 없지만, 파일은 나누는 편이 유지보수에 유리합니다.

권장 구조:

```text
src/server/
  api-plugin.ts        # middleware 등록만 담당
  routes/
    generate.ts        # POST /api/generate, GET /api/jobs
    history.ts         # GET /api/history
    images.ts          # GET /images
  jobs.ts              # Job map, TTL, processJob
  validation.ts        # parseGenerateBody, path validation
```

HTTP 프레임워크를 추가하지 않아도 `IncomingMessage, ServerResponse, next`를 받는 route handler 함수로 충분히 분리할 수 있습니다.

### 3.4 로컬 파일 저장소가 source of truth인데 workspace 메타데이터는 localStorage에만 있음

이미지는 `~/.supporduck/generated/{workspaceId}`에 저장되지만 workspace 목록/name/count는 브라우저 localStorage에만 있습니다. 브라우저 데이터를 지우면 파일은 남지만 workspace navigation은 사라집니다.

권장 방향:

- 로컬 파일 저장소에 `workspaces.json`을 두거나, 각 workspace 디렉터리에 `workspace.json`을 둡니다.
- 브라우저 localStorage는 마지막 active workspace 같은 UI preference만 저장합니다.
- 이렇게 하면 local-first 철학에 더 맞고, 브라우저 상태 초기화에도 데이터 탐색이 가능합니다.

## 4. 코드 레벨 리뷰 & 리팩토링 제안

### 4.1 `readBody()`에 크기 제한 추가

현재 코드: `src/server/api-plugin.ts:45-58`

문제:

- request body 크기 제한이 없습니다.
- reference image base64를 지원할 계획이면 더 위험합니다.

개선 스니펫:

```ts
const MAX_JSON_BODY_BYTES = 12 * 1024 * 1024

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0

    req.on('data', (chunk: Buffer) => {
      total += chunk.byteLength
      if (total > MAX_JSON_BODY_BYTES) {
        req.destroy()
        reject(new Error('Request body too large'))
        return
      }
      chunks.push(chunk)
    })

    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new Error('Invalid JSON body'))
      }
    })

    req.on('error', reject)
  })
}
```

### 4.2 `processJob()`에서 raw body 대신 parsed body 사용

현재 코드: `src/server/api-plugin.ts:73-170`

문제:

- `body`의 unknown 값을 계속 type assertion으로 넘깁니다.
- 저장 metadata 기본값도 실제 생성 기본값과 다를 수 있습니다. 예: `image-gen.ts` 기본 model은 `DEFAULT_MODEL`, 저장 기본 model은 하드코딩 `'gpt-5.4-mini'`입니다: `src/server/api-plugin.ts:116`.

개선 방향:

```ts
async function processJob(jobId: string, params: ParsedGenerateBody): Promise<void> {
  const results = await Promise.allSettled(
    Array.from({ length: params.n }, () =>
      withGenerationSlot(() => generateImage(params)),
    ),
  )

  for (const result of results) {
    if (result.status !== 'fulfilled' || !result.value.b64) continue

    const saved = await saveGeneratedImage(result.value.b64, {
      prompt: result.value.textPrompt,
      userPrompt: params.prompt,
      revisedPrompt: result.value.revisedPrompt,
      mode: params.mode,
      quality: params.quality,
      size: params.size,
      moderation: params.moderation,
      model: params.model,
      format: params.format,
      background: params.background,
      outputCompression: params.outputCompression,
      workspaceId: params.workspaceId,
      usage: result.value.usage,
      webSearchCalls: result.value.webSearchCalls,
      responseId: result.value.responseId,
    })
  }
}
```

### 4.3 `stream-parser.ts`가 마지막 partial buffer를 처리하지 않음

현재 코드: `src/server/stream-parser.ts:24-78`

문제:

- SSE는 보통 `\n\n`로 끝나지만, 네트워크/프록시 구현에 따라 마지막 buffer에 delimiter 없이 남는 데이터가 있을 수 있습니다.
- JSON parse 실패를 모두 무시하므로 실제 이벤트 형식 변경도 조용히 누락될 수 있습니다.

개선 방향:

- block 처리 로직을 함수로 분리합니다.
- stream 종료 후 남은 buffer가 있으면 한 번 더 처리합니다.
- parse 실패는 debug log 정도는 남깁니다.

```ts
function parseSseBlock(block: string): unknown | null {
  const dataLines = block
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.replace(/^data:\s?/, ''))

  const payload = dataLines.join('')
  if (!payload || payload === '[DONE]') return null

  return JSON.parse(payload)
}
```

### 4.4 `classifyError()`의 retryable 정책 재검토

현재 코드: `src/server/classify.ts:55-64`, `src/server/classify.ts:87-94`

문제:

- safety/moderation 계열을 `retryable: true`로 두면 동일 prompt가 자동 재시도되어 같은 거절을 반복할 수 있습니다.
- 반대로 rate limit은 `retryable: false`라 자동 재시도하지 않습니다. 정책 의도는 이해되지만 이름과 UX가 불명확합니다.

권장 방향:

- `retryable`을 "같은 요청을 자동으로 다시 보내면 성공 가능성이 있는가"로 정의합니다.
- safety/moderation은 기본 false, upstream 5xx/network는 true, rate limit은 `retryAfterMs`가 있을 때 delayed retry로 분리합니다.

```ts
type ClassifiedError = {
  code: ErrorCode
  status: number
  message: string
  retryable: boolean
  retryAfterMs?: number
}
```

### 4.5 `Gallery`의 중복 로딩 정리

현재 코드: `src/components/sidebar/Gallery.tsx:76-85`

문제:

- workspace 변경 시 `loadEntries().then(autoSelectLatest)`가 실행됩니다.
- 같은 activeId 변경 때문에 `loadEntries` callback identity도 바뀌어 completedCount effect가 다시 실행될 수 있습니다.
- ESLint `react-hooks/set-state-in-effect`도 실패합니다.

권장 방향:

- history loading을 커스텀 hook으로 분리하고, 데이터 fetch 후 상태 갱신을 한 곳에서 처리합니다.
- completed event는 request store의 completedCount 대신 "generation saved" 이벤트나 명시적 `refreshGallery()` 액션으로 연결하는 편이 더 명확합니다.

간단한 1차 개선:

```tsx
useEffect(() => {
  let cancelled = false

  async function refresh() {
    setLoading(true)
    try {
      const data = await apiLoadHistory(activeId)
      if (cancelled) return
      setEntries(data)
      const views = data.map(entryToView)
      setGalleryEntries(views)
      if (data.length > 0) autoSelectLatest(data)
    } finally {
      if (!cancelled) setLoading(false)
    }
  }

  void refresh()

  return () => {
    cancelled = true
  }
}, [activeId, completedCount, setGalleryEntries, autoSelectLatest])
```

### 4.6 `ConfirmDialog` action semantics 정리

현재 코드: `src/components/common/ConfirmDialog.tsx:51-72`, `src/components/sidebar/WorkspaceSelector.tsx:181-190`

문제:

- `dismissBtn`의 텍스트가 항상 `Cancel`입니다.
- Workspace 삭제에서 cancelLabel은 "Keep images"지만 실제로 workspace를 삭제합니다.
- confirm/cancel/dismiss의 의미가 컴포넌트 이름과 맞지 않습니다.

권장 방향:

- destructive action이 하나면 confirm/cancel 두 버튼만 둡니다.
- 대안 액션이 필요하면 이름을 `ChoiceDialog`로 바꾸고 세 버튼 의미를 명확히 합니다.

```tsx
type ConfirmDialogProps = {
  title: string
  message: string
  confirmLabel: string
  cancelLabel?: string
  onConfirm: () => void
  onCancel: () => void
}
```

## 5. 잠재적 버그 및 성능 병목 구간

### 5.1 최대 48개 동시 generation 호출

위험:

- rate limit과 partial failure를 유발합니다.
- OAuth proxy가 병목이 됩니다.

해결:

- 클라이언트 `MAX_CONCURRENT`를 3으로 낮춥니다.
- 서버에서 upstream semaphore를 둡니다.

### 5.2 localStorage quota와 request persistence

위험:

- 이미지는 비우고 있지만 request list 자체가 계속 늘 수 있습니다.
- persist middleware 오류를 `setStore()`에서는 잡지만 일반 `set()` 호출은 잡지 않습니다: `src/stores/useRequestStore.ts:289-302`, `src/stores/useRequestStore.ts:313-332`.

해결:

- request persistence를 최근 N개로 제한합니다.
- completed history는 파일 저장소에서만 관리합니다.

### 5.3 히스토리 전체 스캔

위험:

- workspace에 이미지가 많아지면 갤러리 최초 렌더링이 느려집니다.

해결:

- `limit`/`cursor` 지원.
- 최신 index 파일 유지.
- 팝업에서는 가상 스크롤.

### 5.4 서버 job TTL과 reload 복구의 불완전성

위험:

- job TTL은 10분입니다: `src/server/api-plugin.ts:31-40`.
- 브라우저가 10분 후 reload하면 generating job은 `Job expired on server`가 됩니다: `src/stores/useRequestStore.ts:138-143`.
- 실제 이미지는 디스크에 저장됐을 수 있는데 request 상태는 failed가 될 수 있습니다.

해결:

- job 완료 결과를 메모리뿐 아니라 job sidecar 또는 history latest timestamp로 복구합니다.
- polling에서 job이 null이면 곧바로 failed 처리하기 전에 history에서 `requestId`/`responseId` 기반으로 검색합니다.

### 5.5 `apiLoadHistory()` query encoding 누락

위험:

- 현재 workspace id 생성 규칙은 안전하지만 API wrapper는 일반 문자열을 그대로 query에 붙입니다: `src/api/client.ts:117-120`.

해결:

```ts
const params = workspaceId
  ? `?workspaceId=${encodeURIComponent(workspaceId)}`
  : ''
```

### 5.6 UI 접근성/키보드 조작 미완성

위험:

- `RequestList`의 clickable div는 `role="button"`과 `tabIndex`가 있지만 Enter/Space key handler가 없습니다: `src/components/sidebar/RequestList.tsx:97-103`.
- resize handle은 mouse 중심입니다. touch/pointer event 대응이 없습니다: `src/hooks/useSidebarResize.ts:15-42`.

해결:

- button을 실제 button으로 쓰거나 key handler를 추가합니다.
- resize는 `PointerEvent` 기반으로 바꿉니다.

## 6. 우선순위 리팩토링 로드맵

### 1단계: 빌드 복구와 dead code 제거

- `tsconfig.json`에서 `baseUrl` 제거 또는 `ignoreDeprecations` 추가.
- `ImageCanvas`에서 `ImageViewer`를 실제 연결.
- 미사용 상수/import 제거.
- `npm run build`, `npm run lint` 통과.

### 2단계: 생성 파라미터 schema 통합

- `src/shared/generation-types.ts` 추가.
- `format`을 client/store/server/storage/history 전체에 연결.
- 서버 입력 validator 추가.
- JPEG transparent 보정은 `format === 'jpeg'` 기준으로만 수행.

### 3단계: 파일 경로 보안 강화

- workspaceId/filename allow-list.
- resolved path base dir 검증.
- 잘못된 path는 400 반환.
- request body 크기 제한 추가.

### 4단계: selection/UX 상태 정리

- canvas selection union 도입.
- workspace 변경 시 selection reset.
- 생성 완료 시 즉시 결과 표시.
- Reference Images dead UI 제거 또는 실제 구현.

### 5단계: 성능과 장기 사용성

- upstream generation semaphore.
- history pagination.
- workspace metadata를 파일 저장소로 이전.
- request persistence pruning.

## 7. 검증 결과

실행한 명령:

```text
npm run build
npm run lint
npx tsc --noEmit --ignoreDeprecations 6.0
```

결과:

- `npm run build`: 실패. `tsconfig.json(26,5)`의 `baseUrl` deprecation error.
- `npm run lint`: 실패. 총 9개 ESLint error.
- `npx tsc --noEmit --ignoreDeprecations 6.0`: 실패. 미사용 import/function/constant 4개.

현재 기준으로 이 프로젝트의 다음 목표는 이미 동작하는 핵심 happy path 위에 **빌드 가능한 기준선 회복**, **포맷/캔버스/워크스페이스 상태 일관성 강화**, **로컬 파일 경로 방어**를 얹는 것입니다. 이 세 가지를 먼저 고치면 이후 UX 개선과 기능 확장이 훨씬 안정적으로 진행됩니다.
