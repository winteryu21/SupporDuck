import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import {
  DEFAULT_ORCHESTRATOR_MODEL,
  validateImageSize,
  type ImageFormat,
  type PromptMode,
} from '../shared/contracts.ts'

/** Available option values for generation parameters. */
export const PARAM_OPTIONS = {
  quality: [
    { value: 'auto', label: 'Auto' },
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
  ],
  size: [
    { value: 'auto', label: 'Auto' },
    { value: '1024x1024', label: '1:1 (1024×1024)' },
    { value: '1536x1024', label: '3:2 (1536×1024)' },
    { value: '1024x1536', label: '2:3 (1024×1536)' },
    { value: '1024x768', label: '4:3 (1024×768)' },
    { value: '768x1024', label: '3:4 (768×1024)' },
    { value: '1920x1088', label: '16:9 (1920×1088)' },
    { value: '1088x1920', label: '9:16 (1088×1920)' },
    { value: '2048x2048', label: '2K (2048×2048)' },
    { value: '3072x1024', label: 'Wide 3:1 (3072×1024)' },
    { value: 'custom', label: 'Custom...' },
  ],
  format: [
    { value: 'png', label: 'PNG' },
    { value: 'webp', label: 'WebP' },
    { value: 'jpeg', label: 'JPEG' },
  ],
  background: [
    { value: 'auto', label: 'Auto' },
    { value: 'opaque', label: 'Opaque' },
  ],
  moderation: [
    { value: 'low', label: 'Low' },
    { value: 'auto', label: 'Auto' },
  ],
  mode: [
    { value: 'direct', label: 'Direct' },
    { value: 'preserve', label: 'Preserve' },
    { value: 'adaptive', label: 'Adaptive' },
  ],
  orchestratorModel: [
    { value: 'gpt-5.6-terra', label: 'gpt-5.6-terra' },
    { value: 'gpt-5.6-sol', label: 'gpt-5.6-sol' },
    { value: 'gpt-5.6-luna', label: 'gpt-5.6-luna' },
  ],
} as const

/** Validate a custom size against the current GPT Image size contract. */
export function validateCustomSize(w: number, h: number): string | null {
  if (!Number.isInteger(w) || !Number.isInteger(h)) return 'Width and height must be integers'
  return validateImageSize(`${w}x${h}`).error
}

export type ParamState = {
  quality: 'auto' | 'low' | 'medium' | 'high'
  size: string
  customWidth: number
  customHeight: number
  format: ImageFormat
  background: 'auto' | 'opaque'
  moderation: 'low' | 'auto'
  promptMode: PromptMode
  orchestratorModel: string
  n: number
  encodingQuality: number
  references: string[]
  /** Adaptive orchestration add-ons toggled by the user. */
  useQualityGuide: boolean
  useStyleGuide: boolean
  /** Optional Responses web grounding for Preserve and Adaptive modes. */
  useWebSearch: boolean
  /** Preserve-only developer instructions appended after the built-in relay policy. */
  useAdditionalOrchestratorInstructions: boolean
  additionalOrchestratorInstructions: string
  /** Library organization inherited by every successful image in the next request. */
  tagIds: string[]
  collectionIds: string[]

  setParam: <K extends keyof Omit<ParamState, 'setParam' | 'setPromptMode' | 'resetAll'>>(
    key: K,
    value: ParamState[K],
  ) => void
  setPromptMode: (mode: PromptMode) => void
  resetAll: () => void
}

const DEFAULTS: Omit<ParamState, 'setParam' | 'setPromptMode' | 'resetAll'> = {
  quality: 'auto',
  size: 'auto',
  customWidth: 1024,
  customHeight: 1024,
  format: 'png',
  background: 'auto',
  moderation: 'low',
  promptMode: 'preserve',
  orchestratorModel: DEFAULT_ORCHESTRATOR_MODEL,
  n: 1,
  encodingQuality: 90,
  references: [],
  useQualityGuide: false,
  useStyleGuide: false,
  useWebSearch: false,
  useAdditionalOrchestratorInstructions: false,
  additionalOrchestratorInstructions: '',
  tagIds: [],
  collectionIds: [],
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeResponsesModeration(value: unknown): 'low' | 'auto' {
  return value === 'auto' ? 'auto' : 'low'
}

/** Translate persisted parameters to the current OAuth-supported contract. */
export function migratePersistedParams(
  value: unknown,
): Omit<ParamState, 'setParam' | 'setPromptMode' | 'resetAll'> {
  if (!isRecord(value)) return { ...DEFAULTS }
  const promptMode: PromptMode | undefined = value.promptMode === 'direct' ||
    value.promptMode === 'preserve' || value.promptMode === 'adaptive'
    ? value.promptMode
    : value.promptMode === 'faithful'
      ? 'direct'
      : value.promptMode === 'assisted' || value.mode === 'auto'
        ? 'adaptive'
        : value.mode === 'direct' ? 'preserve' : undefined
  const orchestratorModel = typeof value.orchestratorModel === 'string'
    ? value.orchestratorModel
    : typeof value.model === 'string' ? value.model : undefined
  const encodingQuality = typeof value.encodingQuality === 'number'
    ? value.encodingQuality
    : typeof value.outputCompression === 'number' ? value.outputCompression : undefined

  const resolvedPromptMode = promptMode ?? DEFAULTS.promptMode
  return {
    ...DEFAULTS,
    quality: value.quality === 'low' || value.quality === 'medium' || value.quality === 'high'
      ? value.quality
      : 'auto',
    size: typeof value.size === 'string' ? value.size : DEFAULTS.size,
    customWidth: typeof value.customWidth === 'number' ? value.customWidth : DEFAULTS.customWidth,
    customHeight: typeof value.customHeight === 'number' ? value.customHeight : DEFAULTS.customHeight,
    format: value.format === 'jpeg' || value.format === 'webp' ? value.format : 'png',
    background: value.background === 'opaque' ? 'opaque' : 'auto',
    moderation: normalizeResponsesModeration(value.moderation),
    promptMode: resolvedPromptMode,
    orchestratorModel: orchestratorModel ?? DEFAULTS.orchestratorModel,
    n: typeof value.n === 'number' ? Math.min(8, Math.max(1, Math.trunc(value.n))) : DEFAULTS.n,
    encodingQuality: encodingQuality === undefined
      ? DEFAULTS.encodingQuality
      : Math.min(100, Math.max(1, Math.trunc(encodingQuality))),
    references: [],
    useQualityGuide: resolvedPromptMode === 'adaptive' && value.useQualityGuide === true,
    useStyleGuide: resolvedPromptMode === 'adaptive' && value.useStyleGuide === true,
    useWebSearch: value.useWebSearch === true,
    useAdditionalOrchestratorInstructions: value.useAdditionalOrchestratorInstructions === true,
    additionalOrchestratorInstructions: typeof value.additionalOrchestratorInstructions === 'string'
      ? value.additionalOrchestratorInstructions
      : '',
    tagIds: Array.isArray(value.tagIds)
      ? value.tagIds.filter((id): id is string => typeof id === 'string').slice(0, 50)
      : [],
    collectionIds: Array.isArray(value.collectionIds)
      ? value.collectionIds.filter((id): id is string => typeof id === 'string').slice(0, 50)
      : [],
  }
}

/** Persistent generation controls; reference bytes intentionally remain transient. */
export const useParamStore = create<ParamState>()(
  persist(
    (set) => ({
      ...DEFAULTS,
      setParam: (key, value) => set({ [key]: value }),
      setPromptMode: (promptMode) => set((state) => ({
        promptMode,
        moderation: normalizeResponsesModeration(state.moderation),
        ...(promptMode === 'adaptive'
          ? {}
          : { useQualityGuide: false, useStyleGuide: false }),
      })),
      resetAll: () => set(DEFAULTS),
    }),
    {
      name: 'supporduck-params',
      version: 8,
      migrate: (persisted) => migratePersistedParams(persisted),
      partialize: (state) => ({
        quality: state.quality,
        size: state.size,
        customWidth: state.customWidth,
        customHeight: state.customHeight,
        format: state.format,
        background: state.background,
        moderation: state.moderation,
        promptMode: state.promptMode,
        orchestratorModel: state.orchestratorModel,
        n: state.n,
        encodingQuality: state.encodingQuality,
        useQualityGuide: state.useQualityGuide,
        useStyleGuide: state.useStyleGuide,
        useWebSearch: state.useWebSearch,
        useAdditionalOrchestratorInstructions: state.useAdditionalOrchestratorInstructions,
        additionalOrchestratorInstructions: state.additionalOrchestratorInstructions,
        tagIds: state.tagIds,
        collectionIds: state.collectionIds,
      }),
    },
  ),
)
