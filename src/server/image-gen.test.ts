import { describe, expect, it } from 'vitest'
import { generateRequestSchema } from '../shared/contracts.ts'
import {
  ProviderError,
  buildImageGenerationPayload,
  enhanceImagePrompt,
  generateImage,
  parseImageGenerationResponse,
} from './image-gen.ts'
import { IMAGE_RELAY_DEVELOPER_PROMPT } from './prompts.ts'

const onePixelPng =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function request(overrides: Record<string, unknown> = {}) {
  const prompt = '  Keep these spaces\nand this line.  '
  return generateRequestSchema.parse({
    prompt,
    approvedPrompt: prompt,
    promptMode: 'faithful',
    orchestratorModel: 'gpt-5.6-terra',
    size: '1024x1232',
    quality: 'low',
    background: 'opaque',
    ...overrides,
  })
}

describe('OAuth Responses image generation', () => {
  it('preserves the approved prompt and isolates the relay instruction', () => {
    const input = request()
    const payload = buildImageGenerationPayload(input)
    const messages = payload.input as Array<{ role: string; content: unknown }>
    const userContent = messages[1].content as Array<Record<string, unknown>>

    expect(messages[0]).toEqual({ role: 'developer', content: IMAGE_RELAY_DEVELOPER_PROMPT })
    expect(userContent).toEqual([{ type: 'input_text', text: input.approvedPrompt }])
    expect(payload).toMatchObject({
      model: 'gpt-5.6-terra',
      tool_choice: 'required',
      tools: [{
        type: 'image_generation',
        quality: 'low',
        size: '1024x1232',
        moderation: 'low',
        background: 'opaque',
      }],
    })
    expect(payload.tools).toHaveLength(1)
    expect(Object.keys((payload.tools as Array<Record<string, unknown>>)[0]).sort()).toEqual([
      'background',
      'moderation',
      'quality',
      'size',
      'type',
    ])
    expect(JSON.stringify(payload)).not.toMatch(/web_search|imageModel|output_format|compression/)
  })

  it('passes inspected reference images as data URLs in the same request', () => {
    const payload = buildImageGenerationPayload(request({ references: [onePixelPng] }))
    const messages = payload.input as Array<{ content: unknown }>
    const content = messages[1].content as Array<Record<string, unknown>>

    expect(content[0]).toEqual({
      type: 'input_image',
      image_url: `data:image/png;base64,${onePixelPng}`,
      detail: 'auto',
    })
    expect(content[1].type).toBe('input_text')
  })

  it('calls only /v1/responses and parses image provenance', async () => {
    const paths: string[] = []
    const result = await generateImage(request(), new AbortController().signal, async (path) => {
      paths.push(path)
      return new Response(JSON.stringify({
        id: 'resp_123',
        output: [{
          type: 'image_generation_call',
          status: 'completed',
          result: onePixelPng,
          revised_prompt: 'Provider revision',
        }],
        usage: { input_tokens: 10 },
      }), { headers: { 'Content-Type': 'application/json' } })
    })

    expect(paths).toEqual(['/v1/responses'])
    expect(result).toMatchObject({
      b64: onePixelPng,
      revisedPrompt: 'Provider revision',
      responseId: 'resp_123',
      textPrompt: '  Keep these spaces\nand this line.  ',
      imageModel: null,
    })
  })

  it('turns refusals and empty results into explicit non-transient errors', () => {
    expect(() => parseImageGenerationResponse({
      output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'Request refused' }] }],
    })).toThrowError(expect.objectContaining<Partial<ProviderError>>({
      code: 'safety_refusal',
      status: 422,
    }))
    expect(() => parseImageGenerationResponse({ output: [] })).toThrowError(
      expect.objectContaining<Partial<ProviderError>>({ code: 'empty_response', status: 422 }),
    )
  })

  it('retains moderation details from structured provider errors', () => {
    expect(() => parseImageGenerationResponse({
      error: {
        message: 'Blocked',
        code: 'moderation_blocked',
        moderation_details: { moderation_stage: 'input', categories: ['violence'] },
      },
    })).toThrowError(expect.objectContaining<Partial<ProviderError>>({
      code: 'moderation_blocked',
      moderationDetails: { moderation_stage: 'input', categories: ['violence'] },
    }))
  })
})

describe('Assisted prompt enhancement', () => {
  it('uses a separate text-only Responses request and preserves the source text', async () => {
    let capturedPath = ''
    let capturedBody: Record<string, unknown> = {}
    const original = '  Source prompt\nwith whitespace.  '
    const enhanced = await enhanceImagePrompt({
      prompt: original,
      orchestratorModel: 'gpt-5.6-terra',
      useQualityGuide: true,
      useStyleGuide: false,
    }, new AbortController().signal, async (path, init) => {
      capturedPath = path
      capturedBody = JSON.parse(String(init.body)) as Record<string, unknown>
      return new Response(JSON.stringify({ output_text: 'Enhanced result' }))
    })

    expect(enhanced).toBe('Enhanced result')
    expect(capturedPath).toBe('/v1/responses')
    expect(capturedBody).not.toHaveProperty('tools')
    const input = capturedBody.input as Array<{ role: string; content: string }>
    expect(input[1]).toEqual({ role: 'user', content: original })
    expect(input[0].content).toContain('Quality guidelines')
  })

  it('does not turn an enhancer refusal into generation', async () => {
    await expect(enhanceImagePrompt({
      prompt: 'Source prompt',
      orchestratorModel: 'gpt-5.6-terra',
      useQualityGuide: false,
      useStyleGuide: false,
    }, new AbortController().signal, async () => new Response(JSON.stringify({
      output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'No' }] }],
    })))).rejects.toMatchObject({ code: 'safety_refusal', status: 422 })
  })
})
