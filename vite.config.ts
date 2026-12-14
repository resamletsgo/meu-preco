/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { viteSingleFile } from 'vite-plugin-singlefile'

// No GitHub Pages o app fica em /meu-preco/. O workflow de deploy define BASE_PATH.
const base = process.env.BASE_PATH || '/'

export default defineConfig(({ mode }) => ({
  base: mode === 'artifact' ? './' : base,
  resolve: {
    alias: [
      // Só o motor WebAssembly (sem WebGPU): arquivo bem menor e funciona em qualquer celular.
      { find: /^onnxruntime-web$/, replacement: 'onnxruntime-web/wasm' },
      // O pacote dos modelos do leitor de cupom não exporta os arquivos: apontamos direto para a pasta.
      {
        find: /^ocr-models\//,
        replacement: fileURLToPath(new URL('./node_modules/@gutenye/ocr-models/assets/', import.meta.url)),
      },
    ],
  },
  build:
    mode === 'artifact'
      ? { outDir: 'dist-artifact' }
      : {
          rolldownOptions: {
            output: {
              // O leitor de cupom fica num arquivo separado ("leitor-…"), baixado só quando usado.
              codeSplitting: {
                groups: [{ name: 'leitor', test: /node_modules[\\/](@techstark|onnxruntime-web|@gutenye|js-clipper)/ }],
              },
            },
          },
        },
  plugins: [
    react(),
    {
      // O js-clipper (usado pelo leitor de cupom) tem comentários em Latin-1, que o bundler recusa.
      name: 'js-clipper-latin1',
      enforce: 'pre',
      load(id) {
        if (id.includes('/js-clipper/clipper.js')) return readFileSync(id.split('?')[0], 'latin1')
      },
    },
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
        globPatterns: ['**/*.{js,css,html,svg,png}'],
        // O leitor de cupom (modelos, wasm e o opencv, ~25 MB) não entra na instalação:
        // é baixado na primeira leitura e guardado para funcionar sem internet.
        globIgnores: ['**/leitor-*.js', '**/receiptOcr-*.js'],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.includes('/assets/'),
            handler: 'CacheFirst',
            options: { cacheName: 'leitor-cupom', expiration: { maxEntries: 30 } },
          },
        ],
      },
    }),
  ],
  test: {
    environment: 'node',
  },
}))
