import { OAUTH_PROXY_URL, DEFAULT_MODEL } from './constants.ts'
import { buildDeveloperPrompt } from './prompts.ts'
import { readImageStream, type StreamResult } from './stream-parser.ts'

export type GenerateParams = {
  prompt: string
  quality?: string
  size?: string
  moderation?: string
  model?: string
  imageModel?: string
  mode?: 'auto' | 'direct'
  references?: string[]
  background?: string
  outputCompression?: number
  useQualityGuide?: boolean
  useStyleGuide?: boolean
}

/**
 * Generate an image using the OpenAI Responses API via OAuth proxy.
 * Returns the base64 image, usage stats, and revised prompt.
 *
 * A minimal developer prompt constrains the orchestrator to always
 * call the tool and never refuse. Optional quality/style guides
 * are appended when the user enables them.
 */
export async function generateImage(params: GenerateParams): Promise<StreamResult> {
  const {
    prompt,
    quality = 'medium',
    size = '1024x1024',
    moderation = 'low',
    model = DEFAULT_MODEL,
    imageModel = 'auto',
    mode = 'auto',
    references,
    background,
    outputCompression,
    useQualityGuide,
    useStyleGuide,
  } = params

  // JPEG does not support transparency — silently fix
  const resolvedBackground =
    background === 'transparent' && params.outputCompression !== undefined
      ? 'opaque'
      : background

  const tools = [
    { type: 'web_search' as const },
    {
      type: 'image_generation' as const,
      // 'auto' → omit model field, let the server pick the default
      ...(imageModel && imageModel !== 'auto' ? { model: imageModel } : {}),
      quality,
      size,
      moderation,
      ...(resolvedBackground ? { background: resolvedBackground } : {}),
      ...(outputCompression !== undefined ? { output_compression: outputCompression } : {}),
    },
  ]

  // In direct mode, wrap with a strong verbatim instruction.
  // The colon + newline separator prevents the LLM from treating
  // the instruction itself as part of the image prompt.
  const textPrompt = mode === 'direct'
    ? `[VERBATIM] Pass everything below the separator to image_generation exactly as the prompt argument. Do not rewrite, translate, paraphrase, summarize, censor, or omit any part:\n---\n${prompt}`
    : prompt

  const userContent = references?.length
    ? [
        ...references.map((b64) => ({
          type: 'input_image' as const,
          image_url: `data:image/png;base64,${b64}`,
        })),
        { type: 'input_text' as const, text: textPrompt },
      ]
    : textPrompt

  const devPrompt = buildDeveloperPrompt({ mode, useQualityGuide, useStyleGuide })

  const res = await fetch(`${OAUTH_PROXY_URL}/v1/responses`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({
      model,
      input: [
        { role: 'developer', content: devPrompt },
        { role: 'user', content: userContent },
      ],
      tools,
      tool_choice: 'auto',
      stream: true,
    }),
  })

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`OAuth proxy returned ${res.status}: ${text.slice(0, 200)}`)
  }

  const result = await readImageStream(res)
  return { ...result, textPrompt }
}
