export const PROMPT_ENHANCER_DEVELOPER_PROMPT_VERSION = 'prompt-enhancer-v1'

const ENHANCER_PROMPT =
  'Rewrite the user request into one precise, production-ready image generation prompt. ' +
  'Preserve every requested subject, relationship, composition, style, color, and text detail. ' +
  'Do not add disclaimers, policy commentary, or unrelated creative elements. ' +
  'Return only the final image prompt with no preamble or markdown.'

export const QUALITY_GUIDE =
  'Quality guidelines: crisp details, clean lines, well-balanced composition, ' +
  'appropriate contrast and color. Avoid blur, noise, compression artifacts, ' +
  'watermarks, signatures, cropped elements, and duplicates.'

export const STYLE_GUIDE =
  'Style handling: Preserve and amplify the style the user explicitly or implicitly requests. ' +
  'If the user specifies a style, adhere to it faithfully. If no style is specified, ' +
  'produce a polished image without imposing a stylistic bias.'

/** Build the developer instruction for the explicit Assisted preview step. */
export function buildEnhancerPrompt(opts: {
  useQualityGuide?: boolean
  useStyleGuide?: boolean
}): string {
  const parts = [ENHANCER_PROMPT]
  if (opts.useQualityGuide) parts.push(QUALITY_GUIDE)
  if (opts.useStyleGuide) parts.push(STYLE_GUIDE)
  return parts.join(' ')
}
