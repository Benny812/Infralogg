# Infralogg deployment on Loopia

The official viewer runs at [https://infralogg.se/](https://infralogg.se/) on Loopia's Unix platform. The verified setup uses Apache 2.4 and PHP 8.3. Keep HTTPS enforcement and the web application firewall enabled, extra short-term caching disabled and compression managed by Loopia.

## Server configuration

Keep [`.htaccess`](.htaccess) outside `public/` and `dist/`. Upload it separately to the website root only when the server configuration changes. It sets UTF-8 for `licenser.txt`, redirects www to the main HTTPS address with status 301, sets cache rules and adds `X-Content-Type-Options: nosniff`.

For the scoped FTP account, FileZilla's remote site **`/` corresponds to `infralogg.se/public_html/`**. Confirm that `index.html` and `licenser.txt` are visible there before overwriting anything.

```text
public_html/
├── .htaccess
├── index.html
├── infralogg-favicon.svg
├── licenser.txt
├── tin.svg
├── assets/
└── projekt/
    └── <project-id>/
        ├── projekt.json
        └── <model>-r01.ifc
```

Project directories are optional and managed independently of application releases. Keep private models outside the web root.

For v0.1.0, public HTTP responses confirmed the configuration's behavior. The remote `.htaccess` was not checksum-verified over FTPS. The verified local configuration was 860 bytes with LF line endings and SHA-256 `4fd5b438abd8d8691f255e1b32d3b971e689bc9fcdf7f223c549b92ed8946cd9`. The repository's .gitattributes rule keeps LF line endings for deployment/loopia/.htaccess on checkout, including on Windows.

## Publish a release with FileZilla

1. Verify the release version, corresponding public source tag and production build. Keep the previous release available for recovery.
2. Connect over FTPS and select binary transfer mode. Open the local `dist/` directory and the remote website root. Transfer the contents of `dist/` in the following order.
3. Upload new hashed files under `assets/` first. Leave older assets in place for open browser sessions.
4. Upload updated root resources, including `licenser.txt` and the SVG files. Confirm successful transfers before continuing.
5. Upload `index.html` last. Check the transfer queue for failures or skipped files, including replacements of equal size.
6. Run the checks below against the ordinary production URLs.

Preserve the deployed `.htaccess` and project directories. Never mirror-delete the web root.

## Cache policy

| Resource | Expected Cache-Control |
| --- | --- |
| `/`, `/index.html`, `/licenser.txt`, `/infralogg-favicon.svg`, `/tin.svg` | `no-cache` |
| Content-hashed JS, CSS and WASM directly under `/assets/` | `public, max-age=31536000, immutable` |

Never replace an immutable asset with different content under the same filename. Review the matching rule if the build changes its eight-character hash format or asset paths. Remove older assets only during planned maintenance after considering open sessions and rollback needs. These application cache rules exclude IFC and JSON project files.

## Post-deployment checks

- Check the HTTPS homepage and confirm that the www redirect preserves paths and query parameters.
- Compare decompressed production files with the verified build using file sizes and SHA-256.
- Check cache headers and `nosniff` on ordinary URLs, including both `/` and `/index.html`. Confirm that compression still works.
- Verify `application/wasm` for WebAssembly and a JavaScript MIME type for modules and workers.
- Open `/licenser.txt` and check UTF-8 rendering. Confirm that the version and source link in **Om Infralogg** match the release.
- Load an approved synthetic IFC file locally in the viewer and check for new browser errors.

## Unexpected response headers

During the initial deployment, `/licenser.txt` lacked the expected cache and nosniff headers even though a fresh query string returned both. A binary re-upload of the unchanged file with a new server modification time restored both headers on the ordinary URL. This worked in practice but does not guarantee a server cache purge.

1. Compare the ordinary URL with a temporary unique query string. Check content, `Last-Modified`, `ETag` and any cache diagnostics.
2. If a re-upload is approved, **disable FileZilla's option to preserve timestamps of transferred files**. Overwrite only the verified file in binary mode.
3. Recheck the ordinary URL for a new modification time, the expected headers and unchanged file content. Record persistent discrepancies and consult Loopia support if needed.

One constructed test URL, `/assets/index-Bl9-uFEz.css?projekt=demo&v=1`, still lacked both headers. The ordinary CSS URL used by the viewer and a fresh query variant returned the expected headers. All three returned identical bytes. This was accepted as a non-blocking observation. The underlying cache mechanism remains unconfirmed.

## Recovery

Before changing server configuration, save the working `.htaccess` outside the web root. If HTTP 500 or another operational failure occurs, stop the rollout and restore the previous file over FTPS. Only remove the new file if the last working setup had no `.htaccess`. Check the homepage, essential assets and any published project files before resuming.

For an application rollback, restore the previous release's required assets and root resources first, then restore its `index.html` last. Preserve project directories and server configuration. Repeat the post-deployment checks.
