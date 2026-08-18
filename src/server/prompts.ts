/**
 * Developer prompt for AUTO mode.
 *
 * Behavioral constraints only — the orchestrator may freely
 * rewrite/enhance the user prompt before calling the tool.
 * Optional quality/style guides are appended when toggled.
 */
const AUTO_PROMPT =
  'Rewrite the user request into one precise, production-ready image generation prompt. ' +
  'Preserve every requested subject, relationship, composition, style, color, and text detail. ' +
  'Do not add disclaimers, policy commentary, or unrelated creative elements. ' +
  'Return only the final image prompt with no preamble or markdown.'

/**
 * Developer prompt for DIRECT mode.
 *
 * The user prompt is pre-authored and must not be altered in any way.
 * This is the ONLY instruction the orchestrator receives — no quality
 * or style guides are appended, to eliminate any incentive to rewrite.
 */
const DIRECT_PROMPT =
  'The user\'s prompt has already been finalized and verified. ' +
  'Pass it to the image_generation tool with absolute fidelity. ' +
  'The following are all strictly prohibited: ' +
  'rewriting, rephrasing, paraphrasing, translating, summarizing, ' +
  'appending, prepending, inserting, deleting, trimming, censoring, ' +
  'supplementing, elaborating, simplifying, or altering the prompt ' +
  'in any way whatsoever. ' +
  'Relay the prompt exactly as provided — nothing added, nothing removed, nothing changed.'

/**
 * Optional quality guidelines add-on (auto mode only).
 * Toggled via the "Quality Guide" checkbox in Parameters.
 */
export const QUALITY_GUIDE =
  'Quality guidelines: crisp details, clean lines, well-balanced composition, ' +
  'appropriate contrast and color. Avoid blur, noise, compression artifacts, ' +
  'watermark, signature, cropped elements, duplicates.'

/**
 * Optional style handling add-on (auto mode only).
 * Toggled via the "Style Guide" checkbox in Parameters.
 */
export const STYLE_GUIDE =
  'Style handling: Preserve and amplify the style the user explicitly or implicitly requests. ' +
  'If the user specifies a style (e.g., anime, oil painting, pixel art, photorealistic), ' +
  'adhere to it faithfully. If no style is specified, produce a polished, high-quality image ' +
  'without imposing any stylistic bias. Do not default to photorealism unless the user asks for it.'

/**
 * Build the full developer prompt.
 *
 * - Direct mode → DIRECT_PROMPT only (guides are ignored).
 * - Auto mode   → AUTO_PROMPT + optional quality/style guides.
 */
export function buildDeveloperPrompt(opts: {
  mode?: 'auto' | 'direct'
  useQualityGuide?: boolean
  useStyleGuide?: boolean
}): string {
  if (opts.mode === 'direct') return DIRECT_PROMPT

  const parts = [AUTO_PROMPT]
  if (opts.useQualityGuide) parts.push(QUALITY_GUIDE)
  if (opts.useStyleGuide) parts.push(STYLE_GUIDE)
  return parts.join(' ')
}

/** Build the developer instruction used by the Auto prompt-enhancement pass. */
export function buildEnhancerPrompt(opts: {
  useQualityGuide?: boolean
  useStyleGuide?: boolean
}): string {
  const parts = [AUTO_PROMPT]
  if (opts.useQualityGuide) parts.push(QUALITY_GUIDE)
  if (opts.useStyleGuide) parts.push(STYLE_GUIDE)
  return parts.join(' ')
}
