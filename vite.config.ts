/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { viteSingleFile } from 'vite-plugin-singlefile'

// No GitHub Pages o app fica em /meu-preco/. O workflow de deploy define BASE_PATH.
const base = process.env.BASE_PATH || '/'

export default defineConfig(({ mode }) => ({
  base: mode === 'artifact' ? './' : base,
  build: mode === 'artifact' ? { outDir: 'dist-artifact' } : undefined,
  plugins: [
    react(),
    mode === 'artifact' ? viteSingleFile() : VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Meu Preço',
        short_name: 'Meu Preço',
        description: 'Escaneie o código de barras, registre o preço e compare entre mercados.',
        lang: 'pt-BR',
        start_url: '.',
        scope: '.',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#f4f6f5',
        theme_color: '#0f8a4b',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,wasm}'],
      },
    }),
  ],
  test: {
    environment: 'node',
  },
}))
