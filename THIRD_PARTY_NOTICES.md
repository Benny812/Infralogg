# Material licenses and third-party notices

| Material | Terms |
| --- | --- |
| Infralogg application and build code, styles, HTML, original TIN pattern, public test scripts and project configuration including JSON | [Mozilla Public License 2.0](LICENSE). JSON needs no inline comments. Dependency metadata retains upstream terms. |
| Original public documentation including README, AGENTS and this guide | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Credit Infralogg contributors, link to the source version and license and indicate changes. |
| Synthetic demo IFC files [r01](examples/projekt/demo/demo-r01.ifc) (originally TIN_01_Basic.ifc) and [r02](examples/projekt/demo/demo-r02.ifc), derived from r01 by adding a raised center point and retriangulating the surface | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [Infralogg logo artwork and favicon](public/infralogg-favicon.svg) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). This dedication does not grant trademark rights in the Infralogg name or imply endorsement. |

## Upstream materials

Infralogg adapts the [IFClite Three.js template](https://github.com/LTplus-AG/ifc-lite/blob/v16.0.0/packages/create-ifc-lite/src/templates/threejs.ts). IFClite components retain MPL-2.0. Original third-party copyrights, source notices and license terms remain applicable.

The [build plugin](application-info.ts) checks installed versions against the lockfile and generates **dist/licenser.txt**. Distribute this file unchanged alongside index.html. It includes IFClite source revisions, the WASM Lifecycle source comparison and its provenance limitation, Three.js and DXF Parser notices, supporting libraries, compression code including the Zlib notice, Vite runtime terms and the upstream WASM inventory. That inventory includes build dependencies and is broader than the linked binaries. The application lists 14 components in Om Infralogg and links to the full local attachment.

Review source references and retained notices again whenever dependencies change. Keep the tagged source accessible with the distribution as described in the [release instructions](README.md#licensing-and-releases).
