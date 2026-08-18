import type { PromptMode } from '../shared/contracts.ts'

export const PRESERVE_DEVELOPER_PROMPT_VERSION = 'preserve-orchestrator-v1'
export const ADAPTIVE_DEVELOPER_PROMPT_VERSION = 'adaptive-orchestrator-v1'

const PRESERVE_PROMPT =
  'Your sole function is to invoke the image_generation tool exactly once. ' +
  'The user prompt is finalized. Relay the user input to image_generation verbatim, preserving ' +
  'every character, line break, language, detail, and constraint. Do not rewrite, translate, ' +
  'summarize, censor, expand, omit, prepend, append, or otherwise alter it. ' +
  'Do not respond with plain text.'

const ADAPTIVE_PROMPT =
  'Your sole function is to invoke the image_generation tool exactly once. ' +
  'Interpret the user request and prepare the image prompt needed to fulfill it well. ' +
  'You may clarify, reorganize, or enrich the prompt, but preserve every explicit subject, ' +
  'relationship, composition, style, color, and text requirement. Do not respond with plain text.'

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
}): string {
  if (opts.mode === 'preserve') return PRESERVE_PROMPT

  const parts = [ADAPTIVE_PROMPT]
  if (opts.useQualityGuide) parts.push(QUALITY_GUIDE)
  if (opts.useStyleGuide) parts.push(STYLE_GUIDE)
  return parts.join(' ')
}

export function getOrchestratorPromptVersion(
  mode: Exclude<PromptMode, 'direct'>,
): string {
  return mode === 'preserve'
    ? PRESERVE_DEVELOPER_PROMPT_VERSION
    : ADAPTIVE_DEVELOPER_PROMPT_VERSION
}
