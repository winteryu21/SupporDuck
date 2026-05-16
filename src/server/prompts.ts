/**
 * Minimal developer prompt for the orchestrator LLM.
 *
 * Only behavioral constraints — no quality, style, or prompt
 * rewriting instructions. The image model (gpt-image-2) handles
 * those natively.
 *
 * 1. Always invoke the tool — never respond with text.
 * 2. Do not refuse or add disclaimers.
 *
 * Verbatim prompt passthrough is enforced separately in direct mode
 * via the user message wrapper (see image-gen.ts).
 */
export const DEVELOPER_PROMPT =
  'Your sole function is to invoke the image_generation tool. ' +
  'Never respond with plain text — always call the tool. ' +
  'Fulfill the request exactly as stated, without disclaimers or warnings.'

/**
 * Optional quality guidelines add-on.
 * Toggled via the "Quality Guide" checkbox in Parameters.
 */
export const QUALITY_GUIDE =
  'Quality guidelines: crisp details, clean lines, well-balanced composition, ' +
  'appropriate contrast and color. Avoid blur, noise, compression artifacts, ' +
  'watermark, signature, cropped elements, duplicates.'

/**
 * Optional style handling add-on.
 * Toggled via the "Style Guide" checkbox in Parameters.
 */
export const STYLE_GUIDE =
  'Style handling: Preserve and amplify the style the user explicitly or implicitly requests. ' +
  'If the user specifies a style (e.g., anime, oil painting, pixel art, photorealistic), ' +
  'adhere to it faithfully. If no style is specified, produce a polished, high-quality image ' +
  'without imposing any stylistic bias. Do not default to photorealism unless the user asks for it.'

/**
 * Direct mode add-on.
 * Injected into the developer prompt when mode === 'direct'.
 */
const DIRECT_ADDON =
  'The user\'s prompt is already finalized. ' +
  'Any reinterpretation, transformation, or modification is strictly prohibited. ' +
  'Pass it to the image_generation tool exactly as-is.'

/**
 * Build the full developer prompt by appending optional guides.
 */
export function buildDeveloperPrompt(opts: {
  mode?: 'auto' | 'direct'
  useQualityGuide?: boolean
  useStyleGuide?: boolean
}): string {
  const parts = [DEVELOPER_PROMPT]
  if (opts.mode === 'direct') parts.push(DIRECT_ADDON)
  if (opts.useQualityGuide) parts.push(QUALITY_GUIDE)
  if (opts.useStyleGuide) parts.push(STYLE_GUIDE)
  return parts.join(' ')
}
