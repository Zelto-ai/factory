import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4141',
        changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyReq', (request, source) => {
            if (source.headers.origin !== 'http://' + source.headers.host) return
            request.setHeader('origin', 'http://127.0.0.1:4141')
          })
        },
      },
    },
  },
})
