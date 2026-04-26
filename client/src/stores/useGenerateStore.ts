import { create } from 'zustand'
import { apiGenerate, type GeneratedImage } from '../api/client.ts'

type GenerateState = {
  prompt: string
  isGenerating: boolean
  generatedImages: GeneratedImage[]
  error: string | null

  setPrompt: (prompt: string) => void
  generate: (workspaceId: string | null) => Promise<void>
  clearError: () => void
  clearImages: () => void
}

/**
 * State for the image generation workflow.
 */
export const useGenerateStore = create<GenerateState>((set, get) => ({
  prompt: '',
  isGenerating: false,
  generatedImages: [],
  error: null,

  setPrompt: (prompt) => set({ prompt }),

  generate: async (workspaceId) => {
    const { prompt } = get()
    if (!prompt.trim() || get().isGenerating) return

    set({ isGenerating: true, error: null })

    try {
      const result = await apiGenerate({
        prompt: prompt.trim(),
        workspaceId,
      })
      set({ generatedImages: result.images ?? [], isGenerating: false })
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Generation failed'
      set({ error: msg, isGenerating: false })
    }
  },

  clearError: () => set({ error: null }),
  clearImages: () => set({ generatedImages: [] }),
}))
