// SPDX-License-Identifier: MPL-2.0
import { preview } from 'vite';
import { readFileSync } from 'node:fs';

// Only expose the approved example alongside the production build.
const demo = new Map(['projekt.json', 'demo-r01.ifc', 'demo-r02.ifc'].map(name => [
  '/projekt/demo/' + name, readFileSync('examples/projekt/demo/' + name),
]));
const server = await preview({
  preview: { host: '127.0.0.1', port: 4198, strictPort: true },
  plugins: [{
    name: 'local-demo',
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        const data = demo.get(req.url);
        if (!data) return next();
        res.setHeader('Content-Type', req.url.endsWith('.json') ? 'application/json' : 'application/octet-stream');
        res.end(data);
      });
    },
  }],
});
server.printUrls();
