import { useState, type ReactNode } from 'react'
import styles from './CollapsibleSection.module.css'

type CollapsibleSectionProps = {
  title: string
  defaultOpen?: boolean
  children: ReactNode
}

/**
 * Collapsible sidebar section with animated expand/collapse.
 */
export function CollapsibleSection({
  title,
  defaultOpen = false,
  children,
}: CollapsibleSectionProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen)

  const handleToggle = () => {
    setIsOpen((prev) => !prev)
  }

  return (
    <div className={styles.section}>
      <button
        className={styles.trigger}
        onClick={handleToggle}
        type="button"
        aria-expanded={isOpen}
      >
        <span className={`${styles.chevron} ${isOpen ? styles.chevronOpen : ''}`}>
          ▸
        </span>
        <span className={styles.title}>{title}</span>
      </button>
      {isOpen && (
        <div className={styles.content}>
          {children}
        </div>
      )}
    </div>
  )
}
