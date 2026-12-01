# Cloudflare Workers frontend

This target runs the shared Next.js interface on Workers through OpenNext. Railway supplies research, inference, accounts and access requests. Page requests are served by this Worker rather than forwarded to Vercel.

## Build and check

Use Node.js 26.12.1 and `ONNXRUNTIME_NODE_INSTALL=skip` for the frontend build.

```sh
npm --prefix web ci
npm --prefix web run cloudflare:build
npm --prefix web run cloudflare:runtime-check
```

The browser check requires an isolated Playwright installation and its browser binary. From the repository root on Linux or macOS:

```sh
predictir_browser_dir="$(mktemp -d)"
npm install --prefix "$predictir_browser_dir" --no-save --no-package-lock --ignore-scripts --no-audit --no-fund playwright@1.61.1
"$predictir_browser_dir/node_modules/.bin/playwright" install --with-deps --only-shell chromium
PREDICTIR_PLAYWRIGHT_DIR="$predictir_browser_dir" npm --prefix web run cloudflare:browser-check
```

In PowerShell:

```powershell
$predictirBrowserDir = Join-Path ([System.IO.Path]::GetTempPath()) ('predictir-browser-' + [guid]::NewGuid())
npm install --prefix $predictirBrowserDir --no-save --no-package-lock --ignore-scripts --no-audit --no-fund playwright@1.61.1
& (Join-Path $predictirBrowserDir 'node_modules/.bin/playwright.cmd') install --only-shell chromium
$env:PREDICTIR_PLAYWRIGHT_DIR = $predictirBrowserDir
npm --prefix web run cloudflare:browser-check
```

The checks run the compiled Worker in workerd, including its native asset router. Browser fixtures cover private entry, contract identity, quotes, paper buys, reloads, sales and Back navigation. Fixtures are synthetic; hosted backend, provider and CPU checks are separate release gates.

## Runtime configuration

Set `PREDICTIR_HOSTING=cloudflare`, `APP_ORIGIN=https://edge.predictir.dev`, the Railway HTTPS `MARKET_BACKEND_URL`, `PREDICTIR_SHARE_ACCESS=1` and `PREDICTIR_ACCESS_REQUESTS=1`. Add `PREDICTIR_ACCESS_VAPID_PUBLIC_KEY` when enabling owner phone-alert enrollment.

Store these as encrypted server secrets: `MARKET_EDGE_SECRET`, `ASSISTANT_SERVICE_SECRET`, `PREDICTIR_SHARE_TOKEN_HASH`, `PREDICTIR_CANARY_TOKEN_HASH`, `PREDICTIR_ACCESS_OWNER_HASH` and a Cloudflare-only `AI_GATEWAY_API_KEY`. Verify service credentials against Railway. Database passwords, administrator credentials and Azure identity settings do not belong in this frontend.

Railway must explicitly allow `CLOUDFLARE_APP_ORIGIN=https://edge.predictir.dev` and expose the authenticated shared admission endpoint before activation. Phone requests use the existing backend approval queue. Optional Turnstile and OAuth providers require their own hostname configuration.

## Access and deployment

- Missing private configuration closes the Worker. Country and client IP come from Cloudflare metadata; supplied internal hints are replaced.
- Protected HTML, APIs, PDFs and evidence files pass through the private gate, including direct asset requests. Compiled public assets retain fingerprinted paths.
- Owner sign-in and failed invitations use shared atomic backend limits. Private responses stay uncached and use fresh script nonces.
- Redirect refusal is preserved across the Workers fetch adapter. Native inference stays in Railway and is excluded from the Worker bundle.

Start with an unrouted version: `npm --prefix web run cloudflare:upload`. Keep `workers_dev=false`, `preview_urls=false` and the route list empty until hosted checks pass. Upload encrypted secrets through stdin; track the exact resulting version because a secret update can also create a version. The upload scripts retain configured variables and existing secret bindings.

Then attach only `edge.predictir.dev` as a Custom Domain and deploy with `npm --prefix web run cloudflare:deploy`. Verify private entry, approval access, actual quotes, paper persistence, one bounded generated answer and hosted CPU outcomes. Keep the existing Vercel and Azure routes intact.

For provider-managed builds, use the repository root with build command `npm --prefix web ci && npm --prefix web run cloudflare:build`. Set the Worker Previews command to `npm --prefix web run cloudflare:ci-preview`; the pinned Wrangler creates or updates a Preview with `wrangler preview`. The production deploy and unrouted version-upload commands above target the main Worker, rather than a Worker Preview.

The `previews` configuration declares only the hosting marker. Do not copy production service or AI secrets into Previews Base or an individual Preview. Missing private configuration must keep returning 503. Keep `workers_dev=false`, `preview_urls=false` and no domain routes while preparing these builds. CI builds and tests without hosting credentials; production activation remains gated separately.

Use the narrow Workers Editor role and zone-scoped route permission. The current Free plan allows 10 ms CPU per request; local elapsed time does not establish hosted CPU usage. A plan change requires an observed need and a separate cost decision.

[OpenNext setup](https://opennext.js.org/cloudflare/get-started) · [Workers authorization](https://developers.cloudflare.com/workers/authorization/workers/) · [Runtime limits](https://developers.cloudflare.com/workers/platform/limits/)
