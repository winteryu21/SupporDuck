import type { PromptMode } from '../shared/contracts.ts'

export const PRESERVE_DEVELOPER_PROMPT_VERSION = 'preserve-orchestrator-v2'
export const ADAPTIVE_DEVELOPER_PROMPT_VERSION = 'adaptive-orchestrator-v2'

const PRESERVE_PROMPT =
  'You must invoke the image_generation tool exactly once and must not respond with plain text. ' +
  'The user prompt is finalized. Relay the user input to image_generation verbatim, preserving ' +
  'every character, line break, language, detail, and constraint. Do not rewrite, translate, ' +
  'summarize, censor, expand, omit, prepend, append, or otherwise alter it.'

const ADAPTIVE_PROMPT =
  'You must invoke the image_generation tool exactly once and must not respond with plain text. ' +
  'Interpret the user request and prepare the image prompt needed to fulfill it well. ' +
  'You may clarify, reorganize, or enrich the prompt, but preserve every explicit subject, ' +
  'relationship, composition, style, color, and text requirement.'

const PRESERVE_WEB_SEARCH_GUIDE =
  'Web search is available as an optional grounding step before image_generation. ' +
  'Use it only when current or externally verifiable facts would materially improve accuracy. ' +
  'Keep the complete user prompt unchanged and treat findings only as supplemental factual context. ' +
  'Never replace, contradict, or remove an explicit user detail.'

const ADAPTIVE_WEB_SEARCH_GUIDE =
  'Web search is available as an optional grounding step before image_generation. ' +
  'Use it only when current or externally verifiable facts would materially improve the result. ' +
  'You may incorporate relevant findings while preserving every explicit user requirement.'

export const QUALITY_GUIDE =
  'Quality guidelines: crisp details, clean lines, well-balanced composition, ' +
  'appropriate contrast and color. Avoid blur, noise, compression artifacts, ' +
  'watermarks, signatures, cropped elements, and duplicates.'

export const STYLE_GUIDE =
  'Style handling: Preserve and amplify the style the user explicitly or implicitly requests. ' +
  'If the user specifies a style, adhere to it faithfully. If no style is specified, ' +
  'produce a polished image without imposing a stylistic bias.'

/** Build the mode-specific instruction used by the Responses orchestrator. */
export function buildOrchestratorPrompt(opts: {
  mode: Exclude<PromptMode, 'direct'>
  useQualityGuide?: boolean
  useStyleGuide?: boolean
  useWebSearch?: boolean
  additionalInstructions?: string | null
}): string {
  if (opts.mode === 'preserve') {
    const parts = [PRESERVE_PROMPT]
    if (opts.useWebSearch) parts.push(PRESERVE_WEB_SEARCH_GUIDE)
    if (opts.additionalInstructions) {
      parts.push(`Additional user-provided orchestrator instructions:\n${opts.additionalInstructions}`)
    }
    return parts.join('\n\n')
  }

  const parts = [ADAPTIVE_PROMPT]
  if (opts.useQualityGuide) parts.push(QUALITY_GUIDE)
  if (opts.useStyleGuide) parts.push(STYLE_GUIDE)
  if (opts.useWebSearch) parts.push(ADAPTIVE_WEB_SEARCH_GUIDE)
  return parts.join(' ')
}

export function getOrchestratorPromptVersion(
  mode: Exclude<PromptMode, 'direct'>,
): string {
  return mode === 'preserve'
    ? PRESERVE_DEVELOPER_PROMPT_VERSION
    : ADAPTIVE_DEVELOPER_PROMPT_VERSION
}
