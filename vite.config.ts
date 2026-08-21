import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

const repositoryBase = '/japanese-lexical-tutor/'

export default defineConfig(({ command }) => ({
  base: command === 'serve' ? '/' : repositoryBase,
  optimizeDeps: {
    exclude: ['@bokuweb/zstd-wasm'],
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['media/_Jap background-dark.png', 'icons/apple-touch-icon.png'],
      manifest: {
        name: 'Japanese Lexical Tutor',
        short_name: 'Lexical Tutor',
        description: 'An offline-first, direction-sensitive Japanese lexical tutor.',
        theme_color: '#17121d',
        background_color: '#17121d',
        display: 'standalone',
        orientation: 'any',
        scope: '.',
        start_url: '.',
        icons: [
          {
            src: 'icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,json,png,ico,wasm}'],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  test: {
    environment: 'node',
    setupFiles: ['./src/test/setup.ts'],
    exclude: ['e2e/**', 'node_modules/**', 'dist/**'],
    sequence: { concurrent: false },
  },
}))
