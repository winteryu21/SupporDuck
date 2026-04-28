import { useRef, useState, useCallback } from 'react'
import { useParamStore } from '../../stores/useParamStore.ts'
import styles from './ReferenceImages.module.css'

const MAX_REFERENCES = 5

/**
 * Read a File as a base64 string (without data URI prefix).
 */
function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = reader.result as string
      // Strip "data:image/...;base64," prefix
      const b64 = result.split(',')[1]
      resolve(b64)
    }
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

/**
 * Reference image upload panel.
 * Supports drag & drop and click to select files.
 * Shows thumbnails with remove buttons. Max 5 images.
 */
export function ReferenceImages() {
  const references = useParamStore((s) => s.references)
  const setParam = useParamStore((s) => s.setParam)
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragOver, setDragOver] = useState(false)

  const remaining = MAX_REFERENCES - references.length

  /** Process selected/dropped files and add as base64. */
  const addFiles = useCallback(async (files: FileList | File[]) => {
    const current = useParamStore.getState().references
    const slots = MAX_REFERENCES - current.length
    if (slots <= 0) return

    const imageFiles = Array.from(files)
      .filter((f) => f.type.startsWith('image/'))
      .slice(0, slots)

    if (imageFiles.length === 0) return

    const b64List = await Promise.all(imageFiles.map(readAsBase64))
    useParamStore.setState((s) => ({
      references: [...s.references, ...b64List],
    }))
  }, [])

  /** Remove a reference by index. */
  const removeRef = (index: number) => {
    setParam('references', references.filter((_, i) => i !== index))
  }

  /** Click the hidden file input. */
  const handleClick = () => {
    if (remaining > 0) inputRef.current?.click()
  }

  /** Handle file input change. */
  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      void addFiles(e.target.files)
      e.target.value = '' // Reset so same file can be re-added
    }
  }

  /** Drag events. */
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    setDragOver(true)
  }
  const handleDragLeave = () => setDragOver(false)
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    if (e.dataTransfer.files.length > 0) {
      void addFiles(e.dataTransfer.files)
    }
  }

  return (
    <div className={styles.container}>
      {/* Thumbnails */}
      {references.length > 0 && (
        <div className={styles.thumbs}>
          {references.map((b64, i) => (
            <div key={i} className={styles.thumbWrapper}>
              <div className={styles.thumb}>
                <img
                  src={`data:image/png;base64,${b64}`}
                  alt={`Reference ${i + 1}`}
                  className={styles.thumbImg}
                />
              </div>
              <button
                className={styles.removeBtn}
                onClick={() => removeRef(i)}
                type="button"
                aria-label={`Remove reference ${i + 1}`}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Dropzone (only show if under limit) */}
      {remaining > 0 && (
        <div
          className={`${styles.dropzone} ${dragOver ? styles.dropzoneActive : ''}`}
          onClick={handleClick}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          role="button"
          tabIndex={0}
        >
          <span className={styles.dropzoneIcon}>📎</span>
          Drop or click to add ({remaining} remaining)
        </div>
      )}

      {/* Hidden file input */}
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: 'none' }}
        onChange={handleInputChange}
      />

      {references.length > 0 && (
        <span className={styles.count}>{references.length}/{MAX_REFERENCES}</span>
      )}
    </div>
  )
}
