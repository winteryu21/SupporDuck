import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { apiPlugin } from './src/server/api-plugin.ts'

export default defineConfig({
  plugins: [react(), apiPlugin()],
  server: {
    port: 5180,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
})
