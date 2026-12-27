# Working on Infralogg

- Keep the viewer read-only. Preserve IFC identity, relationships, classifications, original geometry and metadata. Keep measurements and visualization state separate from IFC data.
- Prefer documented public IFClite and Three.js APIs for the installed versions. Check upstream implementations before adding code. Keep modules focused and avoid unrelated refactoring.
- Distinguish IFC local coordinates, projected coordinates and rendering coordinates. Preserve RTC offsets, axis conventions, map conversion and elevation semantics. Never hard-code a project CRS.
- Preserve both viewer modes and local file privacy. Never upload user models or data. Keep private fixtures outside public assets and version control.
- Preserve the Swedish UI, keyboard and touch accessibility, responsive layout and shared CSS. Favor predictable defaults and contextual help. Base changes on practical needs. Obtain owner approval before adding settings or changing dependencies.
- Reuse documented evidence for unchanged behavior. Run targeted regression tests based on risk. After application changes run npm run typecheck, npm run build and npm test. Report outcomes and limitations separately for automated checks, browser emulation and physical devices.
- Preserve license notices and source availability. Keep public documentation in English. Review changes for private data and unrelated edits. Never discard user work, commit, push or deploy without explicit permission.
