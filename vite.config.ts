// SPDX-License-Identifier: MPL-2.0
import { defineConfig } from 'vite';
import { applicationInfo } from './application-info';

export default defineConfig({
  plugins: [applicationInfo()],
  // Published geometry workers are ES modules and may split chunks.
  worker: { format: 'es' },
  optimizeDeps: {
    exclude: ['@ifc-lite/wasm'],
  },
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
});
