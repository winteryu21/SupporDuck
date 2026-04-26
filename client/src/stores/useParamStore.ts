import { create } from 'zustand'

/** Available option values for generation parameters. */
export const PARAM_OPTIONS = {
  quality: [
    { value: 'auto', label: 'Auto' },
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
  ],
  size: [
    { value: '1024x1024', label: '1:1 (1024²)' },
    { value: '1024x768', label: '4:3' },
    { value: '768x1024', label: '3:4' },
    { value: '1536x1024', label: '3:2' },
    { value: '1024x1536', label: '2:3' },
    { value: '1920x1088', label: '16:9 HD' },
    { value: '1088x1920', label: '9:16' },
    { value: '2048x2048', label: '2K (2048²)' },
    { value: 'auto', label: 'Auto' },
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
} as const

export type ParamState = {
  quality: string
  size: string
  format: string
  background: string
  moderation: string
  mode: 'auto' | 'direct'
  n: number
  outputCompression: number

  setParam: <K extends keyof Omit<ParamState, 'setParam' | 'resetAll'>>(
    key: K,
    value: ParamState[K],
  ) => void
  resetAll: () => void
}

const DEFAULTS: Omit<ParamState, 'setParam' | 'resetAll'> = {
  quality: 'auto',
  size: '1024x1024',
  format: 'png',
  background: 'auto',
  moderation: 'auto',
  mode: 'auto',
  n: 1,
  outputCompression: 90,
}

/**
 * Stores generation parameter selections.
 * Values persist for the session and apply to all new requests.
 */
export const useParamStore = create<ParamState>((set) => ({
  ...DEFAULTS,

  setParam: (key, value) => set({ [key]: value }),
  resetAll: () => set(DEFAULTS),
}))
