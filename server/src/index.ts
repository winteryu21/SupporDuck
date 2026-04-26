import { app } from './app.ts'
import { startOAuthProxy } from './services/oauth-proxy.ts'
import { SERVER_PORT, OAUTH_PROXY_PORT } from './constants.ts'

// Start OAuth proxy
startOAuthProxy(OAUTH_PROXY_PORT)

// Start Express server
app.listen(SERVER_PORT, '127.0.0.1', () => {
  console.log(`[server] SupporDuck API running at http://localhost:${SERVER_PORT}`)
})
