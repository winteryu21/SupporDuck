import { create } from 'zustand'
import {
  apiCreatePromptRecipe,
  apiDeletePromptRecipe,
  apiDeleteStoredImage,
  apiLoadFavorites,
  apiLoadPromptRecipes,
  apiSetImageFavorite,
  type CreatePromptRecipe,
  type DeleteStoredImageResponse,
  type FavoriteImage,
  type PromptRecipe,
} from '../api/client.ts'

export function imageLibraryKey(workspaceId: string | null, filename: string): string {
  return `${workspaceId ?? ''}\u0000${filename}`
}

type LibraryState = {
  favorites: FavoriteImage[]
  recipes: PromptRecipe[]
  initialized: boolean
  loading: boolean
  error: string | null
  imageRevision: number
  pendingFavorites: Record<string, true>
  initialize: () => Promise<void>
  toggleFavorite: (workspaceId: string | null, filename: string) => Promise<boolean>
  deleteImage: (
    workspaceId: string | null,
    filename: string,
  ) => Promise<DeleteStoredImageResponse>
  createRecipe: (input: CreatePromptRecipe) => Promise<PromptRecipe>
  deleteRecipe: (id: string) => Promise<void>
}

let initialization: Promise<void> | null = null

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  favorites: [],
  recipes: [],
  initialized: false,
  loading: false,
  error: null,
  imageRevision: 0,
  pendingFavorites: {},

  initialize: async () => {
    if (get().initialized) return
    if (initialization) return initialization
    set({ loading: true, error: null })
    initialization = Promise.all([apiLoadFavorites(), apiLoadPromptRecipes()])
      .then(([favorites, recipes]) => {
        set({ favorites, recipes, initialized: true, loading: false, error: null })
      })
      .catch((error: unknown) => {
        set({ loading: false, error: errorMessage(error, 'Failed to load the library') })
      })
      .finally(() => {
        initialization = null
      })
    return initialization
  },

  toggleFavorite: async (workspaceId, filename) => {
    const key = imageLibraryKey(workspaceId, filename)
    if (get().pendingFavorites[key]) {
      return get().favorites.some((favorite) => (
        imageLibraryKey(favorite.workspaceId, favorite.filename) === key
      ))
    }
    const nextFavorite = !get().favorites.some((favorite) => (
      imageLibraryKey(favorite.workspaceId, favorite.filename) === key
    ))
    set((state) => ({ pendingFavorites: { ...state.pendingFavorites, [key]: true } }))
    try {
      await apiSetImageFavorite(workspaceId, filename, nextFavorite)
      const favorites = await apiLoadFavorites()
      set({ favorites, error: null })
      return nextFavorite
    } catch (error) {
      const message = errorMessage(error, 'Failed to update favorite')
      set({ error: message })
      throw error
    } finally {
      set((state) => {
        const pendingFavorites = { ...state.pendingFavorites }
        delete pendingFavorites[key]
        return { pendingFavorites }
      })
    }
  },

  deleteImage: async (workspaceId, filename) => {
    try {
      const result = await apiDeleteStoredImage(workspaceId, filename)
      const key = imageLibraryKey(workspaceId, filename)
      set((state) => ({
        favorites: state.favorites.filter((favorite) => (
          imageLibraryKey(favorite.workspaceId, favorite.filename) !== key
        )),
        error: null,
        imageRevision: state.imageRevision + 1,
      }))
      return result
    } catch (error) {
      set({ error: errorMessage(error, 'Failed to delete image') })
      throw error
    }
  },

  createRecipe: async (input) => {
    try {
      const { recipe } = await apiCreatePromptRecipe(input)
      set((state) => ({ recipes: [recipe, ...state.recipes], error: null }))
      return recipe
    } catch (error) {
      set({ error: errorMessage(error, 'Failed to save recipe') })
      throw error
    }
  },

  deleteRecipe: async (id) => {
    try {
      await apiDeletePromptRecipe(id)
      set((state) => ({
        recipes: state.recipes.filter((recipe) => recipe.id !== id),
        error: null,
      }))
    } catch (error) {
      set({ error: errorMessage(error, 'Failed to delete recipe') })
      throw error
    }
  },
}))
