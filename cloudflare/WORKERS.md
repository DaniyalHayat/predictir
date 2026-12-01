# Third frontend on Cloudflare Workers

This target builds the existing Predictir Next.js interface and static assets on Cloudflare Workers. Railway remains the research, inference, account, access-request and MCP backend. It does not forward page requests to the Vercel frontend.

## Build boundary

`@opennextjs/cloudflare` 1.20.19 supports the pinned Next.js 16.4.6. `npm run cloudflare:build` uses the existing Next build with webpack and then the adapter. The Cloudflare-only alias replaces the local API implementation with a closed 503 fallback. The Node backend retains that implementation, including native ONNX inference. The generated Worker must contain neither Transformers nor the native ONNX binding.

The adapter uses its dummy caches: no R2, KV, Durable Object or new paid resource is required. Private pages and APIs retain `private, no-store`. Static assets keep their existing fingerprinted paths. `wrangler.jsonc` disables both workers.dev and preview URLs and defines no public route.

The native asset router runs the Worker first, with HTML and missing-file alias handling disabled. This is required for the private gate to cover legacy HTML, research PDFs and evidence JSON as well as application routes. A direct asset response must never bypass the Worker when private configuration is missing or a browser is anonymous.

## Request boundary

`cloudflare-worker.mjs` refuses requests when private access, the signing secret, backend address or exact HTTPS application origin are missing. It removes supplied internal/Vercel location hints and derives the internal country/IP pair only from Cloudflare request metadata and `CF-Connecting-IP`. Missing, blocked or unknown metadata cannot become a default US identity. The existing access, API proxy and assistant handlers use that trusted pair.

The Cloudflare target leaves response CSP generation to the existing per-request proxy: a static Next configuration header would replace the nonce policy after middleware in this adapter. Its fetch guard converts the unsupported Workers `redirect: error` policy to `manual`, then cancels and rejects redirect responses. This preserves the existing prohibition on forwarding credentials to redirect destinations.

The existing host-only private, owner and guest cookies remain scoped to the third hostname. Invitation and owner approval code checks remain server-side. Owner sign-ins and failed invitation redemptions also use a bounded, authenticated Railway admission endpoint backed by existing atomic storage counters. Successful invitation redemptions do not spend failure capacity. An unavailable shared check closes access rather than accepting a local-only limit.

Railway accepts the third browser origin only when `CLOUDFLARE_APP_ORIGIN` is an exact configured HTTPS origin. The canonical origins remain allowed. Account and stream-lease requests keep their Origin headers. The proxy preserves narrow route, method, body, cookie, country, lease and canary restrictions.

## Configuration before release

- Use the approved new hostname `edge.predictir.dev`, without changing the canonical DNS records.
- Configure the Worker with `PREDICTIR_HOSTING=cloudflare`, its exact `APP_ORIGIN`, private access hashes, `MARKET_BACKEND_URL`, and existing server-only edge and assistant credentials. No secret belongs in the source or public build variables.
- Deploy the backend admission/origin support first, with that exact `CLOUDFLARE_APP_ORIGIN`.
- Configure a separately authorized AI provider credential or delegation. Vercel OIDC is unavailable on Workers. Unconfigured generation returns a truthful unavailable response before consuming its allowance; canary research remains deterministic.
- Preserve optional access challenge and Google provider restrictions when enabling either on the new hostname.

The Worker needs these public configuration values: `PREDICTIR_HOSTING=cloudflare`, `APP_ORIGIN=https://edge.predictir.dev`, the actual Railway HTTPS `MARKET_BACKEND_URL`, `PREDICTIR_SHARE_ACCESS=1`, and `PREDICTIR_ACCESS_REQUESTS=1`. Its only resource binding is the adapter-generated `ASSETS` binding.

Required secret bindings are `MARKET_EDGE_SECRET`, `ASSISTANT_SERVICE_SECRET`, `PREDICTIR_SHARE_TOKEN_HASH`, `PREDICTIR_CANARY_TOKEN_HASH`, `PREDICTIR_ACCESS_OWNER_HASH`, and a separately approved Cloudflare-only `AI_GATEWAY_API_KEY`. Verify shared service credentials against Railway before copying them. Never copy Azure's gateway key. Configure the separate Cloudflare key with the approved 90-day expiry and $3 total provider cap. The existing Railway assistant budget remains authoritative for its shared reservation counters. No database, exchange trading credential, Supabase administrator credential or Azure identity is needed by the Worker.

## Publish sequence

1. Rebase the isolated prototype onto the merged application release, then rerun all build and runtime checks.
2. Use the approved token with Account Workers Editor for the selected account and Zone Workers Routes Edit for `predictir.dev`. The actual token policy UI did not offer an individual Worker restriction; its account-level Editor role cannot create or delete Workers. No DNS, billing or extra read permission was added. Supply the exact account ID. The seven-day token expires December 8, 2026 at 04:59:59 UTC (December 7 locally). Its value stays DPAPI encrypted and is supplied only to the deployment child process environment. The broad Workers OAuth write scope is an alternative only when deliberately selected. A read-only local authentication check found no existing Wrangler login.
3. Deploy the Railway origin/admission support with `CLOUDFLARE_APP_ORIGIN=https://edge.predictir.dev`. Verify backend readiness and that the shared edge/assistant credentials and access hashes actually match the intended service.
4. Upload the reviewed code as a private, unrouted Worker. Keep `workers_dev=false`, `preview_urls=false` and the route list empty. Pass secrets through an in-memory JSON stdin pipe; never put values in arguments, source, a plaintext temporary file or logs. Ordinary `wrangler secret bulk` immediately deploys a new version, so use it only after the reviewed unrouted code is active. `wrangler versions secret bulk` instead prepares an undeployed version: track its returned version ID and activate that exact reviewed code and binding set. A later code upload must not assume it inherits secrets from an unactivated draft. Inspect secret names and binding types only.
5. After proving the configured service path, add only `{"pattern":"edge.predictir.dev","custom_domain":true}` to the route list. Custom Domains provision that hostname's DNS connection and certificate; no main-domain cutover or general DNS write permission is required. Publish the reviewed version and immediately verify private entry, shared admission, real market identity, quotes, paper persistence, deterministic canary, and exactly one bounded normal-user AI response with actual provenance.
6. Verify hosted CPU outcomes under the existing account plan. Do not enable a paid plan or replace an existing canonical route to pass this check. Remove the new domain connection if private access or runtime checks fail.

Relevant provider references: [Worker-scoped roles and route permissions](https://developers.cloudflare.com/workers/authorization/workers/), [Custom Domains configuration](https://developers.cloudflare.com/workers/wrangler/configuration/#custom-domains), and [stdin secret uploads](https://developers.cloudflare.com/workers/wrangler/commands/workers/#secret-bulk).

## Build commands

The Cloudflare project can use the repository root as its build directory. The build command is `npm --prefix web ci && npm --prefix web run cloudflare:build`, with `ONNXRUNTIME_NODE_INSTALL=skip` and `NODE_VERSION=26.12.1` in the build environment. The reviewed production deploy command is `npm --prefix web run cloudflare:deploy`. The non-production version upload command is `npm --prefix web run cloudflare:upload`; it uploads a version without activating it, and preview URLs remain disabled by configuration. These commands require the third-target commit to exist on the selected branch. Leave automatic publishing paused until the release gate passes.

Both upload scripts use `--keep-vars` so reviewed runtime variables configured through the provider are retained. Wrangler preserves existing secret bindings separately; the Cloudflare-only gateway key must remain bound to the resulting version.

The separate Cloudflare checks workflow builds the actual adapter output, runs the strict compiled workerd HTTP checks, and exercises the real browser interface with explicitly synthetic local data. It has no hosting credentials and performs no deployment.

## Required release evidence

Run the focused security and regression tests, `npm run typecheck`, `npm run cloudflare:build`, `npm run cloudflare:dry-run`, and `npm run cloudflare:runtime-check`. Check generated modules for native inference imports and report upload size. Run the real compiled Worker in workerd, including private entry, invitation exchange, workspace assets, contract navigation, quotes, paper actions and reload, deterministic canary, owner revalidation and logout, blocked/missing metadata, rate-limit recovery and stream cancellation.

Local backend fixtures are deliberately simulated and cannot establish hosted Railway/provider parity. Before attaching the new hostname, verify the actual configured backend integration and hosted CPU outcomes. The signed-in provider plan page confirmed Workers Free ($0, 100,000 requests per day and 10 ms CPU per request) on November 30, 2026. Local elapsed time is not hosted CPU proof. A paid plan must not be enabled as an implicit build prerequisite; a plan change requires a concrete review after observing an actual limit failure.

## Primary references

- [OpenNext Cloudflare compatibility](https://opennext.js.org/cloudflare)
- [OpenNext setup](https://opennext.js.org/cloudflare/get-started)
- [OpenNext custom Worker](https://opennext.js.org/cloudflare/howtos/custom-worker)
- [Cloudflare OpenNext integration](https://developers.cloudflare.com/workers/framework-guides/web-apps/opennext/)
- [Cloudflare Node compatibility](https://developers.cloudflare.com/workers/runtime-apis/nodejs/)
- [Cloudflare request metadata](https://developers.cloudflare.com/workers/runtime-apis/request/)
- [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/)

Cloudflare currently recommends the beta vinext API reimplementation for new applications. This target uses the documented OpenNext adapter to preserve the existing Next.js compiler and pinned app behavior. Node middleware is experimental in the adapter, so a build alone cannot establish private proxy correctness.
