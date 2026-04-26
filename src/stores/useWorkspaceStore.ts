import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type Workspace = {
  id: string
  name: string
  createdAt: number
  lastUsedAt: number
  imageCount: number
}

type WorkspaceState = {
  workspaces: Workspace[]
  activeId: string | null  // null = Scratchpad
  isDropdownOpen: boolean

  setActiveId: (id: string | null) => void
  toggleDropdown: () => void
  closeDropdown: () => void
  addWorkspace: (name: string) => void
  deleteWorkspace: (id: string) => void
  renameWorkspace: (id: string, name: string) => void
}

/** Generate a short random ID for workspaces. */
function generateId(): string {
  return `ws_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
}

/**
 * Global workspace state.
 * activeId = null means Scratchpad (default).
 * Persisted to localStorage so workspace selection survives page reloads.
 */
export const useWorkspaceStore = create<WorkspaceState>()(
  persist(
    (set) => ({
      workspaces: [],
      activeId: null,
      isDropdownOpen: false,

      setActiveId: (id) =>
        set((state) => {
          // Update lastUsedAt when switching to a workspace
          if (id !== null) {
            const workspaces = state.workspaces.map((ws) =>
              ws.id === id ? { ...ws, lastUsedAt: Date.now() } : ws,
            )
            return { activeId: id, workspaces, isDropdownOpen: false }
          }
          return { activeId: null, isDropdownOpen: false }
        }),

      toggleDropdown: () =>
        set((state) => ({ isDropdownOpen: !state.isDropdownOpen })),

      closeDropdown: () =>
        set({ isDropdownOpen: false }),

      addWorkspace: (name) =>
        set((state) => {
          const newWs: Workspace = {
            id: generateId(),
            name,
            createdAt: Date.now(),
            lastUsedAt: Date.now(),
            imageCount: 0,
          }
          return {
            workspaces: [...state.workspaces, newWs],
            activeId: newWs.id,
            isDropdownOpen: false,
          }
        }),

      deleteWorkspace: (id) =>
        set((state) => ({
          workspaces: state.workspaces.filter((ws) => ws.id !== id),
          activeId: state.activeId === id ? null : state.activeId,
        })),

      renameWorkspace: (id, name) =>
        set((state) => ({
          workspaces: state.workspaces.map((ws) =>
            ws.id === id ? { ...ws, name } : ws,
          ),
        })),
    }),
    {
      name: 'supporduck-workspaces',
      partialize: (state) => ({
        workspaces: state.workspaces,
        activeId: state.activeId,
        // isDropdownOpen is transient UI state — not persisted
      }),
    },
  ),
)
