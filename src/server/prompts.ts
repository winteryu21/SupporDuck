export const IMAGE_RELAY_DEVELOPER_PROMPT_VERSION = 'image-relay-v1'

/** Keep generation orchestration explicit and avoid an app-owned hidden rewrite. */
export const IMAGE_RELAY_DEVELOPER_PROMPT =
  'Call the image_generation tool exactly once. Copy the user\'s input text verbatim into the tool prompt: ' +
  'do not add, remove, reorder, translate, paraphrase, summarize, or censor it. Do not answer with text.'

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
