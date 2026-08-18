import { create } from 'zustand'
import { persist } from 'zustand/middleware'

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
    { value: 'transparent', label: 'Transparent' },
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
    { value: 'gpt-5.4-mini', label: 'gpt-5.4-mini' },
    { value: 'gpt-5.4', label: 'gpt-5.4' },
    { value: 'gpt-5.5', label: 'gpt-5.5' },
  ],
  imageModel: [
    { value: 'auto', label: 'Auto' },
    { value: 'gpt-image-2', label: 'gpt-image-2' },
    { value: 'gpt-image-1.5', label: 'gpt-image-1.5' },
    { value: 'gpt-image-1', label: 'gpt-image-1' },
    { value: 'gpt-image-1-mini', label: 'gpt-image-1-mini' },
  ],
} as const

/** Validate a custom size: both dimensions must be multiples of 16, min 256, max total ~8MP. */
export function validateCustomSize(w: number, h: number): string | null {
  if (!Number.isInteger(w) || !Number.isInteger(h)) return 'Width and height must be integers'
  if (w < 256 || h < 256) return 'Minimum dimension is 256px'
  if (w % 16 !== 0 || h % 16 !== 0) return 'Width and height must be multiples of 16'
  if (w * h > 8_294_400) return `Total pixels (${(w * h / 1_000_000).toFixed(1)}MP) exceeds 8.3MP limit`
  return null
}

export type ParamState = {
  quality: string
  size: string
  customWidth: number
  customHeight: number
  format: string
  background: string
  moderation: string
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
  model: 'gpt-5.4-mini',
  imageModel: 'auto',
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
