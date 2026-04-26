import { useState, useRef, useEffect } from 'react'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import { ConfirmDialog } from '../common/ConfirmDialog.tsx'
import styles from './WorkspaceSelector.module.css'

/**
 * Dropdown selector for workspaces, placed below the logo in the sidebar.
 * Always visible — shows current workspace name with a dropdown on click.
 */
export function WorkspaceSelector() {
  const {
    workspaces,
    activeId,
    isDropdownOpen,
    setActiveId,
    toggleDropdown,
    closeDropdown,
    addWorkspace,
    deleteWorkspace,
  } = useWorkspaceStore()

  const [isCreating, setIsCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const activeWorkspace = workspaces.find((ws) => ws.id === activeId)
  const displayName = activeWorkspace?.name ?? 'Scratchpad'

  // Close dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        closeDropdown()
        setIsCreating(false)
      }
    }
    if (isDropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside)
    }
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [isDropdownOpen, closeDropdown])

  // Focus input when creating
  useEffect(() => {
    if (isCreating && inputRef.current) {
      inputRef.current.focus()
    }
  }, [isCreating])

  const handleCreate = () => {
    const trimmed = newName.trim()
    if (trimmed) {
      addWorkspace(trimmed)
      setNewName('')
      setIsCreating(false)
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') handleCreate()
    if (e.key === 'Escape') {
      setIsCreating(false)
      setNewName('')
    }
  }

  const handleDeleteConfirm = () => {
    if (deleteTarget) {
      deleteWorkspace(deleteTarget)
      setDeleteTarget(null)
    }
  }

  // Only allow deleting a non-scratchpad workspace
  const canDelete = activeId !== null

  const deleteTargetName = deleteTarget
    ? workspaces.find((ws) => ws.id === deleteTarget)?.name
    : activeWorkspace?.name

  return (
    <div className={styles.container} ref={dropdownRef}>
      <button
        className={styles.trigger}
        onClick={toggleDropdown}
        type="button"
        aria-expanded={isDropdownOpen}
        aria-haspopup="listbox"
      >
        <span className={styles.label}>Workspace</span>
        <span className={styles.value}>
          {activeId === null && <span className={styles.scratchpadIcon}>✦</span>}
          {displayName}
        </span>
        <span className={`${styles.chevron} ${isDropdownOpen ? styles.chevronOpen : ''}`}>
          ▾
        </span>
      </button>

      {isDropdownOpen && (
        <div className={styles.dropdown} role="listbox">
          {/* Scratchpad option */}
          <button
            className={`${styles.option} ${activeId === null ? styles.optionActive : ''}`}
            onClick={() => setActiveId(null)}
            type="button"
            role="option"
            aria-selected={activeId === null}
          >
            <span className={styles.optionIcon}>✦</span>
            <span className={styles.optionName}>Scratchpad</span>
          </button>

          {/* Workspace list */}
          {workspaces.length > 0 && <div className={styles.divider} />}
          {workspaces.map((ws) => (
            <button
              key={ws.id}
              className={`${styles.option} ${activeId === ws.id ? styles.optionActive : ''}`}
              onClick={() => setActiveId(ws.id)}
              type="button"
              role="option"
              aria-selected={activeId === ws.id}
            >
              <span className={styles.optionIcon}>📁</span>
              <span className={styles.optionName}>{ws.name}</span>
              <span className={styles.optionCount}>{ws.imageCount}</span>
            </button>
          ))}

          {/* Actions: New + Delete */}
          <div className={styles.divider} />
          {isCreating ? (
            <div className={styles.createForm}>
              <input
                ref={inputRef}
                className={styles.createInput}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Workspace name..."
                maxLength={40}
              />
              <button
                className={styles.createConfirm}
                onClick={handleCreate}
                type="button"
                disabled={!newName.trim()}
              >
                ✓
              </button>
            </div>
          ) : (
            <button
              className={styles.actionBtn}
              onClick={() => setIsCreating(true)}
              type="button"
            >
              <span className={styles.optionIcon}>+</span>
              <span className={styles.optionName}>New workspace</span>
            </button>
          )}
          {canDelete && (
            <button
              className={`${styles.actionBtn} ${styles.actionBtnDanger}`}
              onClick={() => {
                setDeleteTarget(activeId)
                closeDropdown()
              }}
              type="button"
            >
              <span className={styles.optionIcon}>🗑</span>
              <span className={styles.optionName}>Delete "{activeWorkspace?.name}"</span>
            </button>
          )}
        </div>
      )}

      {/* Delete confirmation dialog */}
      {deleteTarget && (
        <ConfirmDialog
          title="Delete workspace"
          message={`"${deleteTargetName}" workspace will be deleted. What about the generated images?`}
          confirmLabel="Delete images too"
          cancelLabel="Keep images"
          onConfirm={handleDeleteConfirm}
          onCancel={() => {
            if (deleteTarget) deleteWorkspace(deleteTarget)
            setDeleteTarget(null)
          }}
          onClose={() => setDeleteTarget(null)}
        />
      )}
    </div>
  )
}
