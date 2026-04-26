/** Size presets for image generation (all values must be 16px multiples). */
export const SIZE_PRESETS: Record<string, string> = {
  '1:1': '1024x1024',
  '4:3': '1024x768',
  '3:4': '768x1024',
  '16:9 HD': '1920x1088',
  '9:16': '1088x1920',
  '3:2': '1536x1024',
  '2:3': '1024x1536',
  '2K': '2048x2048',
  'Wide 3:1': '3072x1024',
  auto: 'auto',
}

export const OAUTH_PROXY_PORT = 10531
export const OAUTH_PROXY_URL = `http://127.0.0.1:${OAUTH_PROXY_PORT}`
export const SERVER_PORT = 3333
export const DEFAULT_MODEL = 'gpt-5.4-mini'
