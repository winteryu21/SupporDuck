import { CollapsibleSection } from './CollapsibleSection.tsx'
import { WorkspaceSelector } from './WorkspaceSelector.tsx'
import { RequestList } from './RequestList.tsx'
import { ParamPanel } from './ParamPanel.tsx'
import { useRequestStore } from '../../stores/useRequestStore.ts'
import { useParamStore } from '../../stores/useParamStore.ts'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import { apiShutdownServer } from '../../api/client.ts'
import { useState } from 'react'
import styles from './Sidebar.module.css'

/**
 * Left sidebar containing all controls.
 * Sections: Logo, Workspace, Prompt, Requests, Reference Images, Parameters, History.
 */
export function Sidebar() {
  const addRequest = useRequestStore((s) => s.addRequest)
  const activeId = useWorkspaceStore((s) => s.activeId)
  const params = useParamStore()
  const [prompt, setPrompt] = useState('')
  const [serverStatus, setServerStatus] = useState<'idle' | 'stopping' | 'stopped'>('idle')

  const handleSubmit = () => {
    if (!prompt.trim()) return
    addRequest(prompt.trim(), activeId, {
      quality: params.quality,
      size: params.size,
      moderation: params.moderation,
      mode: params.mode,
      background: params.background,
      outputCompression: params.outputCompression,
      n: params.n,
    })
    setPrompt('')
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      handleSubmit()
    }
  }

  return (
    <div className={styles.container}>
      {/* ── Fixed header ── */}
      <div className={styles.header}>
        <span className={styles.logo}>🦆</span>
        <h1 className={styles.title}>SupporDuck</h1>
      </div>

      {/* ── Workspace selector (always visible) ── */}
      <WorkspaceSelector />

      {/* ── Scrollable sections ── */}
      <div className={styles.sections}>
        <CollapsibleSection title="Prompt" defaultOpen>
          <div className={styles.promptArea}>
            <textarea
              className={styles.textarea}
              placeholder="Describe the image you want to generate..."
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={handleKeyDown}
            />
            <button
              className={styles.generateBtn}
              type="button"
              onClick={handleSubmit}
              disabled={!prompt.trim()}
            >
              Generate
            </button>
          </div>
        </CollapsibleSection>

        <CollapsibleSection title="Requests" defaultOpen>
          <RequestList />
        </CollapsibleSection>

        <CollapsibleSection title="Reference Images" defaultOpen>
          <div className={styles.dropzone}>
            <span className={styles.dropzoneIcon}>📎</span>
            <p className={styles.dropzoneText}>
              Drag & drop or click to upload
            </p>
          </div>
        </CollapsibleSection>

        <CollapsibleSection title="Parameters">
          <ParamPanel />
        </CollapsibleSection>

        <CollapsibleSection title="History">
          <div className={styles.paramPlaceholder}>
            <p className={styles.paramLabel}>Generation history will appear here</p>
          </div>
        </CollapsibleSection>
      </div>

      {/* ── Fixed footer ── */}
      <div className={styles.footer}>
        <button className={styles.themeToggle} type="button" aria-label="Toggle theme">
          ☾
        </button>
        <button
          className={`${styles.stopServerBtn} ${serverStatus === 'stopped' ? styles.stopServerStopped : ''}`}
          type="button"
          disabled={serverStatus !== 'idle'}
          onClick={async () => {
            if (!confirm('Stop the server and clean up all ports?')) return
            setServerStatus('stopping')
            await apiShutdownServer()
            setServerStatus('stopped')
          }}
          title="Stop server & clean up ports"
        >
          {serverStatus === 'idle' && '⏻ Stop Server'}
          {serverStatus === 'stopping' && '⏳ Stopping...'}
          {serverStatus === 'stopped' && '✓ Server Stopped'}
        </button>
      </div>
    </div>
  )
}
