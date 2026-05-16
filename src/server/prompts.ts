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
