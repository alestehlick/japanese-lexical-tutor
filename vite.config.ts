import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

const repositoryBase = '/japanese-lexical-tutor/'

export default defineConfig(({ command }) => ({
  base: command === 'serve' ? '/' : repositoryBase,
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['media/_Jap background-dark.png'],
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
            src: 'media/_Jap background-dark.png',
            sizes: 'any',
            type: 'image/png',
            purpose: 'any',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,json,png,mp3,ico}'],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  test: {
    environment: 'node',
    setupFiles: ['./src/test/setup.ts'],
    sequence: { concurrent: false },
  },
}))
