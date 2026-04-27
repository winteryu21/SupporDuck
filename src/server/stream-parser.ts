export type StreamResult = {
  b64: string | null
  usage: Record<string, unknown> | null
  webSearchCalls: number
  revisedPrompt: string | null
  responseId: string | null
  textPrompt: string
}

/**
 * Parse an SSE stream from the OpenAI Responses API.
 * Extracts the final base64 image, usage info, and revised prompt.
 */
export async function readImageStream(res: Response): Promise<StreamResult> {
  const reader = (res.body as ReadableStream<Uint8Array>).getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let imageB64: string | null = null
  let usage: Record<string, unknown> | null = null
  let webSearchCalls = 0
  let revisedPrompt: string | null = null
  let responseId: string | null = null

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    let boundary: number
    while ((boundary = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)

      // Extract SSE "data: ..." lines
      let eventData = ''
      for (const line of block.split('\n')) {
        if (line.startsWith('data: ')) eventData += line.slice(6)
      }
      if (!eventData || eventData === '[DONE]') continue

      try {
        const data = JSON.parse(eventData)

        // Final image received
        if (data.type === 'response.output_item.done'
            && data.item?.type === 'image_generation_call') {
          if (data.item.result) imageB64 = data.item.result
          if (data.item.revised_prompt) revisedPrompt = data.item.revised_prompt
        }

        // Web search call count
        if (data.type === 'response.output_item.done'
            && data.item?.type === 'web_search_call') {
          webSearchCalls += 1
        }

        // Response completed — usage stats
        if (data.type === 'response.completed') {
          usage = (data.response?.usage as Record<string, unknown>) ?? null
          responseId = (data.response?.id as string) ?? null
          const ws = data.response?.tool_usage?.web_search?.num_requests
          if (typeof ws === 'number' && ws > webSearchCalls) webSearchCalls = ws
        }

        // Stream error — preserve the error code for classify.ts
        if (data.type === 'error') {
          const code = data.error?.code || 'unknown'
          const errMsg = data.error?.message || ''
          throw new Error(`Stream error [${code}]: ${errMsg}`)
        }
      } catch (e) {
        if (e instanceof Error && e.message.startsWith('Stream error')) throw e
        // Ignore JSON parse failures on partial data
      }
    }
  }

  return { b64: imageB64, usage, webSearchCalls, revisedPrompt, responseId, textPrompt: '' }
}
