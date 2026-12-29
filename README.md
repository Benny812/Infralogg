# Infralogg

Infralogg is a read-only browser viewer for IFC infrastructure models, with particular attention to IFC4X3. The interface is in Swedish.

The official deployment is available at [https://infralogg.se/](https://infralogg.se/).
See the [Loopia deployment guide](deployment/loopia/README.md) for server configuration, release procedures, cache management and recovery.

IFClite parses IFC data and generates geometry locally. Three.js renders the scene. The application grew from the [IFClite Three.js template](https://github.com/LTplus-AG/ifc-lite/blob/v16.0.0/packages/create-ifc-lite/src/templates/threejs.ts).

## Using the viewer

- Open the root page and choose a local IFC file. Local IFC and optional DXF files are processed in the browser without uploading them. The viewer leaves the original files unchanged.
- Open the [public demo](https://infralogg.se/?projekt=demo) to load `demo-r02.ifc` automatically. This synthetic terrain has a central point 3 m above the four corners. The original flat surface is preserved in `demo-r01.ifc`. The application menu provides model and application information. Local IFC selection, replacement and closing are unavailable in this mode. Local DXF overlays remain available.
- Inspect objects, properties and classifications, switch between perspective and plan views, use the grid, measure distances, elevations, slopes and areas, or inspect sections. Snapping starts enabled. The 2D/3D button names the destination view.
- Check coordinate systems before adding DXF data. Usable IFC georeferencing selects projected coordinates by default. This does not establish that the DXF uses that system. No general reprojection is performed.

## Build and preview

Use Node.js 24 and npm with the included lockfile. Run from the repository root.

```sh
npm ci
npm run typecheck
npm run build
npm test
npm run demo
```

Open [local mode](http://127.0.0.1:4198/) or the [demo project](http://127.0.0.1:4198/?projekt=demo). The loopback server serves the demo configuration and both IFC revisions separately from the production build. Stop it with Ctrl+C. For development use `npm run dev`. Use an HTTP server rather than opening the HTML file directly.

## Static deployment and revisions

Serve the contents of `dist/` at the HTTPS origin root. Keep project files outside the build. For the demo, copy `examples/projekt/demo/` to `projekt/demo/` under the web root. Each project needs a separate folder containing a versioned IFC file and UTF-8 `projekt.json`.

```json
{
  "name": "Infralogg – Testprojekt",
  "model": "demo-r02.ifc"
}
```

Use one project identifier beginning with an ASCII letter or digit and containing only ASCII letters, digits, underscores or hyphens. Use a single filename ending in -r01.ifc or similar, with no path. See [the loader](src/project-viewer.ts) for exact validation. Requests must stay on the same origin without redirects. Anyone with access to an unprotected project can download and copy it.

Upload each new model under a fresh revision name before replacing the JSON. Configuration is fetched with no-store at startup. An open session retains its model. Never mirror-delete the web root during an application update. Upload hashed assets first, retain previous assets for open sessions, update the root resources and publish the HTML last. Serve WASM as application/wasm and JavaScript workers with a JavaScript MIME type. Revalidate unversioned resources and disable directory listings.

## Limits and checks

Use a modern browser with WebGL, WebAssembly and worker support. Large models can exhaust available device memory. Download time depends on network and file size. Measurements depend on the input geometry and coordinate metadata. This viewer does not edit or export modified IFC models.

The public tests cover touch precision activation and distribution contents, including notices and the demo. Run them after building. In the 0.1.0 preparation build, local selection and automatic project loading opened the synthetic model in Edge. Start page geometry and typography matched the previous layout at 1366×850, 850×600, 390×844, 844×390, 768×1024 and 1024×768 CSS pixels. Mobile checks used emulation. Physical mobile project loading and live hosting remain unverified.

## Licensing and releases

Code and the TIN background are MPL-2.0. The [logo and favicon](public/infralogg-favicon.svg) are dedicated under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). This dedication grants no trademark rights in the Infralogg name. See [LICENSE](LICENSE) and [material licenses and third-party notices](THIRD_PARTY_NOTICES.md) for documentation, demo, artwork and dependencies.

Before distribution set the top-level `repository` string in package.json to the real canonical GitHub HTTPS repository URL without a trailing slash or .git suffix. Build from the reviewed tag vX.Y.Z matching the package version. Verify that Om Infralogg and licenser.txt link to the public source at that exact tag. Keep the corresponding source available for each distributed version.
