import { OAUTH_PROXY_URL, DEFAULT_MODEL } from '../constants.ts'
import {
  GENERATE_DEVELOPER_PROMPT,
  RESEARCH_SUFFIX,
  AUTO_PROMPT_FIDELITY_SUFFIX,
  DIRECT_PROMPT_FIDELITY_SUFFIX,
} from '../prompts/index.ts'
import { readImageStream, type StreamResult } from './stream-parser.ts'

export type GenerateParams = {
  prompt: string
  quality?: string
  size?: string
  moderation?: string
  model?: string
  mode?: 'auto' | 'direct'
  references?: string[]
  background?: string
  outputCompression?: number
}

/**
 * Generate an image using the OpenAI Responses API via OAuth proxy.
 * Returns the base64 image, usage stats, and revised prompt.
 */
export async function generateImage(params: GenerateParams): Promise<StreamResult> {
  const {
    prompt,
    quality = 'medium',
    size = '1024x1024',
    moderation = 'low',
    model = DEFAULT_MODEL,
    mode = 'auto',
    references,
    background,
    outputCompression,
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
      quality,
      size,
      moderation,
      ...(resolvedBackground ? { background: resolvedBackground } : {}),
      ...(outputCompression !== undefined ? { output_compression: outputCompression } : {}),
    },
  ]

  const textPrompt = mode === 'direct'
    ? `Generate an image with this exact prompt, no modifications: ${prompt}${DIRECT_PROMPT_FIDELITY_SUFFIX}`
    : `Generate an image: ${prompt}${RESEARCH_SUFFIX}${AUTO_PROMPT_FIDELITY_SUFFIX}`

  const userContent = references?.length
    ? [
        ...references.map((b64) => ({
          type: 'input_image' as const,
          image_url: `data:image/png;base64,${b64}`,
        })),
        { type: 'input_text' as const, text: textPrompt },
      ]
    : textPrompt

  const res = await fetch(`${OAUTH_PROXY_URL}/v1/responses`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({
      model,
      input: [
        { role: 'developer', content: GENERATE_DEVELOPER_PROMPT },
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

  return readImageStream(res)
}

/**
 * Generate with a single retry on failure or empty response.
 */
export async function generateWithRetry(
  params: GenerateParams,
  maxRetries = 1,
): Promise<StreamResult> {
  let lastErr: Error | undefined
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const result = await generateImage(params)
      if (result.b64) return result
      lastErr = new Error('Empty response (output filter blocked)')
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e))
    }
    if (attempt < maxRetries) {
      console.log(`[gen] Retry ${attempt + 1}/${maxRetries}...`)
    }
  }
  throw lastErr ?? new Error('Generation failed')
}
