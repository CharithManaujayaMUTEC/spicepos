import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'SpicePOS',
        short_name: 'SpicePOS',
        description: 'Offline-first point of sale for spice shops',
        theme_color: '#16a34a',
        background_color: '#f3f6f4',
        display: 'standalone',
        start_url: '/',
        icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }],
      },
      workbox: {
        // App shell is precached so the POS boots with no network; API calls are never cached by the SW
        // (offline data lives in IndexedDB, see src/lib/db.js).
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//],
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
        // Product photos are cached the first time they are seen, so the POS shows them offline too.
        runtimeCaching: [{
          urlPattern: ({ url }) => url.pathname.startsWith('/products/'),
          handler: 'CacheFirst',
          options: { cacheName: 'product-images', expiration: { maxEntries: 300 } },
        }],
      },
    }),
  ],
  server: { port: 5173, proxy: { '/api': process.env.API_URL || 'http://localhost:3001' } },
})
