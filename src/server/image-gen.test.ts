import { describe, expect, it } from 'vitest'
import { generateRequestSchema } from '../shared/contracts.ts'
import {
  ProviderError,
  buildImageEditPayload,
  buildImageGenerationPayload,
  buildResponsesImagePayload,
  generateImage,
  parseImageGenerationResponse,
  parseResponsesImageResponse,
} from './image-gen.ts'

const onePixelPng =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function request(overrides: Record<string, unknown> = {}) {
  const prompt = '  Keep these spaces\nand this line.  '
  return generateRequestSchema.parse({
    prompt,
    approvedPrompt: prompt,
    enhancedPrompt: null,
    promptMode: 'preserve',
    moderation: 'low',
    orchestratorModel: 'gpt-5.6-terra',
    size: '1024x1232',
    quality: 'low',
    background: 'opaque',
    ...overrides,
  })
}

function directRequest(overrides: Record<string, unknown> = {}) {
  return request({
    promptMode: 'direct',
    moderation: 'provider_default',
    ...overrides,
  })
}

describe('Direct OAuth Images generation', () => {
  it('defaults omitted Direct moderation to provider control', () => {
    const prompt = 'Direct default'
    expect(generateRequestSchema.parse({
      prompt,
      approvedPrompt: prompt,
      promptMode: 'direct',
    }).moderation).toBe('provider_default')
  })

  it('preserves the prompt and sends only supported generation options', () => {
    const input = directRequest()
    const payload = buildImageGenerationPayload(input)

    expect(payload).toEqual({
      model: 'gpt-image-2',
      prompt: input.prompt,
      quality: 'low',
      size: '1024x1232',
      background: 'opaque',
    })
    expect(JSON.stringify(payload)).not.toMatch(/orchestrator|web_search|output_format|compression|moderation|"n"/)
  })

  it('uses the minimal payload for provider-default options', () => {
    const input = directRequest({ quality: 'auto', size: 'auto', background: 'auto' })
    expect(buildImageGenerationPayload(input)).toEqual({
      model: 'gpt-image-2',
      prompt: input.prompt,
    })
  })

  it('builds inspected reference images as standard multipart edit fields', () => {
    const payload = buildImageEditPayload(directRequest({ references: [onePixelPng] }))
    const images = payload.getAll('image[]')

    expect(payload.get('model')).toBe('gpt-image-2')
    expect(payload.get('prompt')).toBe('  Keep these spaces\nand this line.  ')
    expect(payload.has('moderation')).toBe(false)
    expect(payload.has('n')).toBe(false)
    expect(images).toHaveLength(1)
    expect(images[0]).toBeInstanceOf(Blob)
    expect((images[0] as Blob).type).toBe('image/png')
  })

  it('calls only the OAuth Images route and records provenance', async () => {
    const paths: string[] = []
    const result = await generateImage(directRequest(), new AbortController().signal, async (path) => {
      paths.push(path)
      return new Response(JSON.stringify({
        id: 'resp_123',
        model: 'gpt-image-2',
        data: [{ b64_json: onePixelPng, revised_prompt: 'Provider revision' }],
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
      directRequest({ references: [onePixelPng] }),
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
})

describe('integrated OAuth Responses generation', () => {
  it('separates the exact Preserve prompt from its developer instruction', () => {
    const input = request()
    const payload = buildResponsesImagePayload(input)
    const messages = payload.input as Array<{ role: string; content: unknown }>
    const tools = payload.tools as Array<Record<string, unknown>>

    expect(messages[1]).toEqual({ role: 'user', content: input.prompt })
    expect(messages[0].content).toContain('Relay the user input to image_generation verbatim')
    expect(tools).toEqual([{
      type: 'image_generation',
      quality: 'low',
      size: '1024x1232',
      moderation: 'low',
      background: 'opaque',
    }])
    expect(payload.tool_choice).toBe('required')
    expect(JSON.stringify(payload)).not.toMatch(/web_search|gpt-image|output_format|compression|"n"/)
  })

  it('appends custom Preserve instructions without changing the image prompt', () => {
    const additional = 'Keep the relay concise and do not add contextual framing.'
    const input = request({ additionalOrchestratorInstructions: additional })
    const payload = buildResponsesImagePayload(input)
    const messages = payload.input as Array<{ role: string; content: string }>

    expect(messages[0].content).toContain('Relay the user input to image_generation verbatim')
    expect(messages[0].content).toContain(`Additional user-provided orchestrator instructions:\n${additional}`)
    expect(messages[1]).toEqual({ role: 'user', content: input.prompt })
    expect(generateRequestSchema.safeParse({
      ...input,
      promptMode: 'adaptive',
    }).success).toBe(false)
  })

  it('allows Adaptive guidance without changing the user message', () => {
    const input = request({
      promptMode: 'adaptive',
      useQualityGuide: true,
      useStyleGuide: true,
    })
    const payload = buildResponsesImagePayload(input)
    const messages = payload.input as Array<{ role: string; content: string }>

    expect(messages[1].content).toBe(input.prompt)
    expect(messages[0].content).toContain('You may clarify, reorganize, or enrich the prompt')
    expect(messages[0].content).toContain('Quality guidelines')
    expect(messages[0].content).toContain('Style handling')
  })

  it.each(['preserve', 'adaptive'] as const)(
    'adds optional Web Search grounding in %s mode',
    (promptMode) => {
      const input = request({ promptMode, useWebSearch: true })
      const payload = buildResponsesImagePayload(input)
      const messages = payload.input as Array<{ role: string; content: string }>

      expect(payload.tools).toEqual([
        { type: 'web_search' },
        {
          type: 'image_generation',
          quality: 'low',
          size: '1024x1232',
          moderation: 'low',
          background: 'opaque',
        },
      ])
      expect(payload.include).toEqual(['web_search_call.action.sources'])
      expect(payload.tool_choice).toBe('required')
      expect(messages[0].content).toContain('Web search is available as an optional grounding step')
      expect(messages[1]).toEqual({ role: 'user', content: input.prompt })
    },
  )

  it('rejects Web Search in Direct mode at the request boundary', () => {
    expect(() => directRequest({ useWebSearch: true })).toThrowError(/Web Search is only supported/)
  })

  it('includes MIME-checked references in the same Responses request', () => {
    const payload = buildResponsesImagePayload(request({ references: [onePixelPng] }))
    const messages = payload.input as Array<{ role: string; content: unknown }>
    const content = messages[1].content as Array<Record<string, string>>

    expect(content[0]).toEqual({
      type: 'input_image',
      image_url: `data:image/png;base64,${onePixelPng}`,
    })
    expect(content[1]).toEqual({
      type: 'input_text',
      text: '  Keep these spaces\nand this line.  ',
    })
  })

  it('calls only Responses and parses the image tool output', async () => {
    let capturedPath = ''
    let capturedPayload: Record<string, unknown> = {}
    const result = await generateImage(request(), new AbortController().signal, async (path, init) => {
      capturedPath = path
      capturedPayload = JSON.parse(String(init.body)) as Record<string, unknown>
      return new Response(JSON.stringify({
        id: 'resp_tool_123',
        output: [{
          type: 'image_generation_call',
          result: onePixelPng,
          revised_prompt: 'Provider-revised image prompt',
          moderation_details: { filtered: false },
        }],
        usage: { total_tokens: 42 },
      }))
    })

    expect(capturedPath).toBe('/v1/responses')
    expect(capturedPayload).toHaveProperty('tools')
    expect(result).toMatchObject({
      b64: onePixelPng,
      revisedPrompt: 'Provider-revised image prompt',
      responseId: 'resp_tool_123',
      requestedImageModel: 'managed',
      imageModel: null,
      moderationDetails: { filtered: false },
      transport: 'oauth_responses_image_generation',
      webSearchCalls: 0,
      webSearchSources: [],
    })
  })

  it('records actual Web Search calls and valid unique sources', () => {
    const result = parseResponsesImageResponse({
      id: 'resp_search',
      output: [
        {
          type: 'web_search_call',
          action: {
            type: 'search',
            sources: [
              { url: 'https://example.com/reference', title: 'Reference' },
              { url: 'https://example.com/reference', title: 'Duplicate' },
              { url: 'javascript:alert(1)', title: 'Unsafe' },
            ],
          },
        },
        { type: 'web_search_call', action: { type: 'open_page' } },
        { type: 'image_generation_call', result: onePixelPng },
      ],
    }, request({ useWebSearch: true }))

    expect(result.webSearchCalls).toBe(2)
    expect(result.webSearchSources).toEqual([{
      url: 'https://example.com/reference',
      title: 'Reference',
    }])
  })

  it('classifies an explicit refusal and an empty tool result as terminal', () => {
    const input = request()
    expect(() => parseResponsesImageResponse({
      output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'No' }] }],
    }, input)).toThrowError(expect.objectContaining<Partial<ProviderError>>({
      code: 'safety_refusal',
      status: 422,
    }))
    expect(() => parseResponsesImageResponse({ output: [] }, input)).toThrowError(
      expect.objectContaining<Partial<ProviderError>>({ code: 'empty_response', status: 422 }),
    )
  })

  it('retains structured provider moderation errors', () => {
    expect(() => parseResponsesImageResponse({
      error: {
        message: 'Blocked',
        code: 'moderation_blocked',
        moderation_details: { moderation_stage: 'input' },
      },
    }, request())).toThrowError(expect.objectContaining<Partial<ProviderError>>({
      code: 'moderation_blocked',
      moderationDetails: { moderation_stage: 'input' },
    }))
  })

  it.each([
    ['rate_limit_exceeded', 429],
    ['server_error', 502],
  ] as const)('preserves transient %s response failures', (code, status) => {
    expect(() => parseResponsesImageResponse({
      error: { message: code, code },
    }, request())).toThrowError(expect.objectContaining<Partial<ProviderError>>({ code, status }))
  })
})
