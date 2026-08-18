# AGENTS.md — SupporDuck

> Design and implement a flawlessly engineered software architecture that pursues the ultimate UX.
> Write code that minimizes bugs, maximizes reusability, and ensures easy maintainability.
> Eliminate unnecessary complexity, avoid over-engineering, and keep the code intuitive and concise.

## Project Overview

SupporDuck is a local-first web UI for OpenAI image generation. It reuses Codex
CLI authentication, generates through either OAuth Images or the integrated
OAuth Responses image tool, and persists images with rich sidecar metadata to
the local filesystem.

**Single-process architecture.** No Express, no separate API server. The Vite
dev server hosts both the React frontend and all API routes through a custom
`configureServer` plugin (`src/server/api-plugin.ts`).

| Layer    | Stack                                   |
| -------- | --------------------------------------- |
| Frontend | React 19, Zustand 5, CSS Modules        |
| Backend  | Vite 8 `configureServer` middleware      |
| Language | TypeScript 6 (strict)                    |
| Auth     | Codex OAuth credentials + pinned proxy   |

## Directory Layout

```
src/
├── api/              # Client-side fetch wrappers (client.ts)
├── components/
│   ├── canvas/       # Main image viewer
│   ├── common/       # Shared UI primitives
│   └── sidebar/      # Prompt, Params, Requests, History panels
├── hooks/            # Custom React hooks
├── server/           # Server logic (runs inside Vite plugin, Node.js env)
│   ├── api-plugin.ts       # Route handler (/api/generate, /api/history)
│   ├── classify.ts         # Error classification → code + retryable flag
│   ├── constants.ts        # Ports, model defaults, URLs
│   ├── file-storage.ts     # Image + JSON sidecar save/load
│   ├── generation-service.ts # Queue item → provider call → image save
│   ├── image-gen.ts        # Direct Images + integrated Responses generation
│   ├── job-repository.ts   # SQLite job/item persistence
│   ├── job-runner.ts       # Fair scheduling, cancellation, retry
│   ├── oauth-proxy.ts      # Adopt or start pinned OAuth proxy
│   ├── oauth-transport.ts  # Standard Responses transport over Codex OAuth
│   ├── prompts.ts          # Versioned Preserve/Adaptive instructions
│   └── api-plugin.ts       # HTTP routes + runtime composition
├── shared/           # Runtime schemas and client/server contracts
├── stores/           # Zustand stores (one per domain)
│   ├── useParamStore.ts     # Quality, size, format, mode, etc.
│   ├── useRequestStore.ts   # Server job synchronization and UI selection
│   ├── useRuntimeStore.ts   # Capabilities and health
│   ├── useThemeStore.ts     # Persistent visual theme
│   └── useWorkspaceStore.ts # Workspace selection
├── styles/           # Global CSS, design tokens (tokens.css)
├── App.tsx
└── main.tsx
```

> The root-level `server/` directory is **legacy dead code** from the old
> Express architecture. The real server code lives in `src/server/`.

## Coding Conventions

- **Language:** TypeScript strict mode, no `any` unless unavoidable.
- **Modules:** ESM only. Always include `.ts` extension in imports.
- **Components:** Functional components + hooks. No classes.
- **Styling:** CSS Modules (`.module.css`). Design tokens in `styles/tokens.css`.
- **State:** Zustand. One store per domain. Keep stores minimal.
- **Naming:** `camelCase` variables/functions, `PascalCase` components/types, `UPPER_SNAKE` constants.
- **Formatting:** 2-space indent, single quotes, no semicolons.
- **Logging:** Server logs use `console.log` with `[tag]` prefix (e.g. `[gen]`, `[oauth]`).

## Git Strategy

- **Default branch:** `develop`
- **Commit style:** Conventional Commits (`feat:`, `fix:`, `refactor:`, `docs:`, `chore:`).
- **No `main` branch yet.** Will be created for stable releases.
- Keep commits atomic — one logical change per commit.

## Testing

Vitest covers pure logic and API routes; Playwright covers key UI flows and
responsive layouts. Required verification commands are `npm run lint`,
`npm run build`, `npm run test`, and `npm run test:e2e`.

- Unit tests for `classify.ts`, `validateCustomSize`, prompt builders.
- Integration tests for `api-plugin.ts` route handlers.
- No tests for React components unless they contain non-trivial logic.

## Do NOT

- **Do NOT add Express or any HTTP framework.** API routes go in `api-plugin.ts`.
- **Do NOT create a separate server process.** Everything runs in Vite's dev server.
- **Do NOT use `require()` or CommonJS.** The project is ESM-only.
- **Do NOT hardcode ports.** Use `constants.ts`.
- **Do NOT send hosted Responses tools through the proxy or the generic
  `createOpenAIOAuthTransport` compatibility adapter.** Responses Lite models
  rewrite them as `additional_tools`, preventing hosted image generation.
  Preserve and Adaptive use the narrow standard-tool transport in
  `oauth-transport.ts`; OAuth credentials and token refresh still come from the
  pinned packages.
- **Do NOT send `moderation` to ChatGPT OAuth Images.** Direct moderation is
  provider-controlled. `low | auto` applies only to the Responses image tool.
- **Do NOT send upstream `n`.** Image count is implemented as separate durable
  queue items so retries and partial completion remain image-granular.
- **Do NOT strip or omit existing comments/docstrings** when editing files.
- **Do NOT use Tailwind.** Styling is vanilla CSS Modules with design tokens.

## Ports

| Service       | Port  | Notes                           |
| ------------- | ----- | ------------------------------- |
| Vite dev      | 5180  | Frontend + API                  |
| OAuth proxy   | 10531 | Adopted if compatible; otherwise started in-process |

## Key Architecture Decisions

### Prompt Pipeline
Schema-v5 keeps `original`, legacy-compatible `enhanced`, `approved`, `sent`, and
provider-reported `revised` fields. New jobs always store `enhanced = null` and
`approved === original`; the app never performs a separate hidden rewrite.

- `Direct` sends the original prompt through OAuth Images without an
  orchestrator. Moderation is provider-controlled.
- `Preserve` sends the original prompt and a separate verbatim-relay developer
  instruction through OAuth Responses with one `image_generation` tool.
- `Adaptive` uses the same integrated Responses call but allows the selected
  orchestrator to interpret or enrich the prompt. Quality/style guides apply
  only here.
- Optional Web Search is available in Preserve and Adaptive. The orchestrator
  decides whether to call it before the required image generation; the request,
  actual call count, and returned sources are recorded separately. Direct does
  not support Web Search.

Responses generation does not select an image model locally. The exact user
input, developer instruction, provider revision, transport, moderation mode,
and search provenance are recorded independently.

### Request Queue (`job-repository.ts`, `job-runner.ts`)
- Jobs and per-image items persist in `~/.supporduck/supporduck.sqlite`.
- Global image concurrency is persisted in SQLite, configurable from 1 to 48,
  and defaults to the legacy peak of 48. Jobs are scheduled fairly.
- Auto-retry runs up to 4 times for 429, timeout, network, and 5xx failures.
- `Retry-After` and exponential backoff are respected; safety failures stop.
- Browser refresh does not affect work. Running items found after a server
  restart become `interrupted` to avoid accidental duplicate billing.
- `useRequestStore` only polls server state and sends commands.

### Error Classification (`classify.ts`)
- Server classifies errors into typed codes (`RATE_LIMITED`, `SAFETY_REFUSAL`, etc.).
- Each code carries a `retryable` boolean consumed by `job-runner.ts`.
- Provider status, error code, `Retry-After`, and narrowly scoped message
  fallbacks are normalized before retry policy is applied.

### Image Storage
- Path: `~/.supporduck/generated/{workspaceId}/`
- Image file: `{timestamp}_{randomHex}.{format}`
- Metadata sidecar: `.meta/{filename}.json`. Schema v4 separates prompt
  provenance, developer instruction, request, provider output, and stored output.
- Provider output is inspected before storage and is never resized or cropped.
  Only file encoding is converted to the requested PNG, JPEG, or WebP format.
- A custom-size mismatch records `OUTPUT_SIZE_MISMATCH`; it is never hidden or
  repaired locally. The provider image model stays null when it is not reported.
- Thumbnail: `.thumbs/{basename}_thumb.webp`.

### Custom Size Validation
- Width and height must be multiples of 16.
- Maximum edge: 3840px; maximum aspect ratio: 3:1.
- Minimum total pixels: 655,360.
- Maximum total pixels: 8,294,400 (~8.3MP).
- Client sends `WxH` string directly; no server-side size preset mapping.
