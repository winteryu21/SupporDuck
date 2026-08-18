import { describe, expect, it } from 'vitest'
import { generateRequestSchema } from '../shared/contracts.ts'
import {
  ProviderError,
  buildImageEditPayload,
  buildImageGenerationPayload,
  enhanceImagePrompt,
  generateImage,
  parseImageGenerationResponse,
} from './image-gen.ts'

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

describe('OAuth Images generation', () => {
  it('preserves the approved prompt and sends only supported generation options', () => {
    const input = request()
    const payload = buildImageGenerationPayload(input)

    expect(payload).toEqual({
      model: 'gpt-image-2',
      prompt: input.approvedPrompt,
      quality: 'low',
      size: '1024x1232',
      background: 'opaque',
    })
    expect(JSON.stringify(payload)).not.toMatch(/orchestrator|web_search|output_format|compression|moderation|"n"/)
  })

  it('uses the minimal OAuth payload for provider-default options', () => {
    const input = request({ quality: 'auto', size: 'auto', background: 'auto' })

    expect(buildImageGenerationPayload(input)).toEqual({
      model: 'gpt-image-2',
      prompt: input.approvedPrompt,
    })
  })

  it('builds inspected reference images as standard multipart edit fields', () => {
    const payload = buildImageEditPayload(request({ references: [onePixelPng] }))
    const images = payload.getAll('image[]')

    expect(payload.get('model')).toBe('gpt-image-2')
    expect(payload.get('prompt')).toBe('  Keep these spaces\nand this line.  ')
    expect(payload.has('moderation')).toBe(false)
    expect(payload.has('n')).toBe(false)
    expect(images).toHaveLength(1)
    expect(images[0]).toBeInstanceOf(Blob)
    expect((images[0] as Blob).type).toBe('image/png')
  })

  it('calls the OAuth Images generation route and parses image provenance', async () => {
    const paths: string[] = []
    const result = await generateImage(request(), new AbortController().signal, async (path) => {
      paths.push(path)
      return new Response(JSON.stringify({
        id: 'resp_123',
        model: 'gpt-image-2',
        data: [{
          b64_json: onePixelPng,
          revised_prompt: 'Provider revision',
        }],
        usage: { input_tokens: 10 },
      }), { headers: { 'Content-Type': 'application/json' } })
    })

    expect(paths).toEqual(['/v1/images/generations'])
    expect(result).toMatchObject({
      b64: onePixelPng,
      revisedPrompt: 'Provider revision',
      responseId: 'resp_123',
      textPrompt: '  Keep these spaces\nand this line.  ',
      requestedImageModel: 'gpt-image-2',
      imageModel: 'gpt-image-2',
      transport: 'oauth_images_generation',
    })
  })

  it('uses the OAuth Images edit route when references are present', async () => {
    let capturedPath = ''
    let capturedBody: BodyInit | null | undefined
    const result = await generateImage(
      request({ references: [onePixelPng] }),
      new AbortController().signal,
      async (path, init) => {
        capturedPath = path
        capturedBody = init.body
        return new Response(JSON.stringify({ data: [{ b64_json: onePixelPng }] }))
      },
    )

    expect(capturedPath).toBe('/v1/images/edits')
    expect(capturedBody).toBeInstanceOf(FormData)
    expect(result.transport).toBe('oauth_images_edit')
  })

  it('turns empty results into an explicit non-transient error', () => {
    expect(() => parseImageGenerationResponse({ data: [] })).toThrowError(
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
