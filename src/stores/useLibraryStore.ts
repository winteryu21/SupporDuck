import { create } from 'zustand'
import {
  apiCreateLibraryCollection,
  apiCreateLibraryTag,
  apiCreatePromptRecipe,
  apiDeletePromptRecipe,
  apiDeleteStoredImage,
  apiLoadFavorites,
  apiLoadLibraryOrganization,
  apiLoadPromptRecipes,
  apiSetImageFavorite,
  apiUpdateImageOrganization,
  type CreatePromptRecipe,
  type DeleteStoredImageResponse,
  type FavoriteImage,
  type ImageOrganizationUpdate,
  type LibraryCollection,
  type LibraryTag,
  type PromptRecipe,
} from '../api/client.ts'

export function imageLibraryKey(workspaceId: string | null, filename: string): string {
  return `${workspaceId ?? ''}\u0000${filename}`
}

type LibraryState = {
  favorites: FavoriteImage[]
  recipes: PromptRecipe[]
  tags: LibraryTag[]
  collections: LibraryCollection[]
  initialized: boolean
  loading: boolean
  error: string | null
  imageRevision: number
  pendingFavorites: Record<string, true>
  initialize: () => Promise<void>
  refreshOrganization: () => Promise<void>
  toggleFavorite: (workspaceId: string | null, filename: string) => Promise<boolean>
  deleteImage: (
    workspaceId: string | null,
    filename: string,
  ) => Promise<DeleteStoredImageResponse>
  createTag: (name: string) => Promise<LibraryTag>
  createCollection: (name: string) => Promise<LibraryCollection>
  updateImageOrganization: (update: ImageOrganizationUpdate) => Promise<void>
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
  tags: [],
  collections: [],
  initialized: false,
  loading: false,
  error: null,
  imageRevision: 0,
  pendingFavorites: {},

  initialize: async () => {
    if (get().initialized) return
    if (initialization) return initialization
    set({ loading: true, error: null })
    initialization = Promise.all([
      apiLoadFavorites(),
      apiLoadPromptRecipes(),
      apiLoadLibraryOrganization(),
    ])
      .then(([favorites, recipes, organization]) => {
        set({
          favorites,
          recipes,
          tags: organization.tags,
          collections: organization.collections,
          initialized: true,
          loading: false,
          error: null,
        })
      })
      .catch((error: unknown) => {
        set({ loading: false, error: errorMessage(error, 'Failed to load the library') })
      })
      .finally(() => {
        initialization = null
      })
    return initialization
  },

  refreshOrganization: async () => {
    try {
      const organization = await apiLoadLibraryOrganization()
      set({
        tags: organization.tags,
        collections: organization.collections,
        error: null,
      })
    } catch (error) {
      set({ error: errorMessage(error, 'Failed to refresh library organization') })
      throw error
    }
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

  createTag: async (name) => {
    try {
      const { tag } = await apiCreateLibraryTag({ name })
      set((state) => ({
        tags: [...state.tags.filter((candidate) => candidate.id !== tag.id), tag]
          .sort((left, right) => left.name.localeCompare(right.name)),
        error: null,
      }))
      return tag
    } catch (error) {
      set({ error: errorMessage(error, 'Failed to create tag') })
      throw error
    }
  },

  createCollection: async (name) => {
    try {
      const { collection } = await apiCreateLibraryCollection({ name })
      set((state) => ({
        collections: [
          ...state.collections.filter((candidate) => candidate.id !== collection.id),
          collection,
        ].sort((left, right) => left.name.localeCompare(right.name)),
        error: null,
      }))
      return collection
    } catch (error) {
      set({ error: errorMessage(error, 'Failed to create collection') })
      throw error
    }
  },

  updateImageOrganization: async (update) => {
    try {
      await apiUpdateImageOrganization(update)
      const organization = await apiLoadLibraryOrganization()
      set((state) => ({
        tags: organization.tags,
        collections: organization.collections,
        imageRevision: state.imageRevision + 1,
        error: null,
      }))
    } catch (error) {
      set({ error: errorMessage(error, 'Failed to organize image') })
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
