import { describe, expect, it, vi } from 'vitest'
import type { OpenAIOAuthSession } from '@openai-oauth/core'
import { createOAuthResponsesTransport } from './oauth-transport.ts'

const session: OpenAIOAuthSession = {
  accessToken: 'test-access-token',
  accountId: 'test-account',
}

function event(type: string, payload: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`
}

describe('direct OAuth Responses transport', () => {
  it('preserves hosted tools and collects search and image results from SSE', async () => {
    let upstreamBody: Record<string, unknown> = {}
    let upstreamHeaders = new Headers()
    const fetchImpl = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      upstreamBody = JSON.parse(String(init?.body)) as Record<string, unknown>
      upstreamHeaders = new Headers(init?.headers)
      const stream = [
        event('response.output_item.done', {
          item: {
            id: 'ws_1',
            type: 'web_search_call',
            status: 'completed',
            action: {
              type: 'search',
              sources: [{ url: 'https://example.com/reference' }],
            },
          },
          output_index: 0,
        }),
        event('response.output_item.added', {
          item: { id: 'ig_1', type: 'image_generation_call', status: 'in_progress' },
          output_index: 0,
        }),
        event('response.image_generation_call.partial_image', {
          item_id: 'ig_1',
          partial_image_b64: 'intermediate-image-base64',
        }),
        event('response.output_item.done', {
          item: {
            id: 'ig_1',
            type: 'image_generation_call',
            status: 'completed',
            result: 'final-image-base64',
          },
          output_index: 0,
        }),
        event('response.completed', {
          response: {
            id: 'resp_1',
            status: 'completed',
            output: [
              { id: 'ws_1', type: 'web_search_call', status: 'completed' },
              { id: 'ig_1', type: 'image_generation_call', status: 'completed' },
            ],
          },
        }),
      ].join('')
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    })
    const request = createOAuthResponsesTransport({
      getSession: async () => session,
      fetchImpl,
      baseUrl: 'https://chatgpt.test/backend-api/codex',
    })

    const response = await request('/v1/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-5.6-terra',
        input: [{ role: 'user', content: 'Keep this exact prompt' }],
        tools: [
          { type: 'web_search' },
          { type: 'image_generation', moderation: 'low' },
        ],
        tool_choice: 'required',
        include: ['web_search_call.action.sources'],
        stream: false,
      }),
    })
    const completed = await response.json() as {
      output: Array<Record<string, unknown>>
    }

    expect(upstreamBody).toMatchObject({
      model: 'gpt-5.6-terra',
      input: [{ role: 'user', content: 'Keep this exact prompt' }],
      tools: [
        { type: 'web_search' },
        { type: 'image_generation', moderation: 'low' },
      ],
      tool_choice: 'required',
      include: [
        'web_search_call.action.sources',
        'reasoning.encrypted_content',
      ],
      store: false,
      stream: true,
    })
    expect(upstreamBody).not.toHaveProperty('additional_tools')
    expect(upstreamHeaders.get('authorization')).toBe('Bearer test-access-token')
    expect(upstreamHeaders.get('chatgpt-account-id')).toBe('test-account')
    expect(upstreamHeaders.has('x-openai-internal-codex-responses-lite')).toBe(false)
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(completed.output[0]).toMatchObject({
      id: 'ws_1',
      type: 'web_search_call',
      action: {
        sources: [{ url: 'https://example.com/reference' }],
      },
    })
    expect(completed.output[1]).toMatchObject({
      id: 'ig_1',
      type: 'image_generation_call',
      status: 'completed',
      result: 'final-image-base64',
    })
  })

  it('passes upstream HTTP errors through without attempting SSE collection', async () => {
    const request = createOAuthResponsesTransport({
      getSession: async () => session,
      fetchImpl: async () => new Response(JSON.stringify({
        error: { message: 'Bad tool option', code: 'invalid_request_error' },
      }), { status: 400, headers: { 'Content-Type': 'application/json' } }),
    })

    const response = await request('/v1/responses', {
      method: 'POST',
      body: JSON.stringify({ input: 'test', stream: false }),
    })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'invalid_request_error' },
    })
  })
})
