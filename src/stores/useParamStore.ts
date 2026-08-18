import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import {
  DEFAULT_IMAGE_MODEL,
  DEFAULT_TEXT_MODEL,
  validateImageSize,
  type ImageFormat,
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
    { value: 'auto', label: 'Auto' },
    { value: 'low', label: 'Low' },
  ],
  mode: [
    { value: 'auto', label: 'Auto (enhanced)' },
    { value: 'direct', label: 'Direct (as-is)' },
  ],
  model: [
    { value: 'gpt-5.6-terra', label: 'gpt-5.6-terra' },
    { value: 'gpt-5.6-sol', label: 'gpt-5.6-sol' },
    { value: 'gpt-5.6-luna', label: 'gpt-5.6-luna' },
  ],
  imageModel: [
    { value: 'gpt-image-2', label: 'gpt-image-2' },
  ],
} as const

/** Validate a custom size against the current gpt-image-2 size contract. */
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
  background: 'auto' | 'opaque' | 'transparent'
  moderation: 'auto' | 'low'
  mode: 'auto' | 'direct'
  model: string
  imageModel: string
  n: number
  outputCompression: number
  references: string[]
  /** Developer prompt add-ons toggled by the user. */
  useQualityGuide: boolean
  useStyleGuide: boolean

  setParam: <K extends keyof Omit<ParamState, 'setParam' | 'resetAll'>>(
    key: K,
    value: ParamState[K],
  ) => void
  resetAll: () => void
}

const DEFAULTS: Omit<ParamState, 'setParam' | 'resetAll'> = {
  quality: 'auto',
  size: 'auto',
  customWidth: 1024,
  customHeight: 1024,
  format: 'png',
  background: 'auto',
  moderation: 'auto',
  mode: 'auto',
  model: DEFAULT_TEXT_MODEL,
  imageModel: DEFAULT_IMAGE_MODEL,
  n: 1,
  outputCompression: 90,
  references: [],
  useQualityGuide: false,
  useStyleGuide: false,
}

/**
 * Stores generation parameter selections.
 * Persisted to localStorage so settings survive page reloads.
 */
export const useParamStore = create<ParamState>()(
  persist(
    (set) => ({
      ...DEFAULTS,

      setParam: (key, value) => set({ [key]: value }),
      resetAll: () => set(DEFAULTS),
    }),
    {
      name: 'supporduck-params',
      // Persist only data fields. References contain base64 and are intentionally transient.
      partialize: (state) => ({
        quality: state.quality,
        size: state.size,
        customWidth: state.customWidth,
        customHeight: state.customHeight,
        format: state.format,
        background: state.background,
        moderation: state.moderation,
        mode: state.mode,
        model: state.model,
        imageModel: state.imageModel,
        n: state.n,
        outputCompression: state.outputCompression,
        useQualityGuide: state.useQualityGuide,
        useStyleGuide: state.useStyleGuide,
      }),
    },
  ),
)
