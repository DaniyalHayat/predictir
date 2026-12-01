# Predictir

**Market research and paper trading**

Compare live exchange prices with independent forecasts, inspect the evidence, and practise with a paper portfolio.

[Open Predictir](https://predictir.dev)

Enter the workspace without an invitation or owner approval. Start with a guest paper portfolio; signing in is optional. Predictir accounts belong to this app only.

![Predictir workspace with live contracts, YES and NO prices, model probabilities, price history and order-book depth](docs/screenshots/market-workspace.png)

**Live discovery and research.** Browse up to 20 active contracts sampled by traded volume, two-sided depth and spread, switch between nine categories, or open an exact exchange ticker or link. Compare market-implied probabilities with supported model estimates and uncertainty. **Ask why** connects the selected contract's prices, fees, settlement terms and evidence to a plain-language trade view.

**Paper trading.** Set a quantity and loss budget, inspect estimated fees and available depth, then record a simulated buy. Track cash, positions and P/L in **My Trades**, close positions against observed bids, and review supported HOLD/SELL decisions.

![Paper-trading panel with contract quantity, loss budget, estimated entry cost and simulated cash balance](docs/screenshots/paper-trading.png)

**Execution lab.** Compare a risk-aware schedule with an even-paced benchmark under the same assumptions. Inspect estimated fills, fees, execution cost and inventory risk; export the scenario for review. Execution assumptions stay separate from the outcome forecast.

![Execution lab showing an observed-book fill estimate and side-by-side schedule costs and risk](docs/screenshots/execution-lab.png)

Screenshots captured November 30, 2026. Prices change; all trading shown is simulated.

Independent forecasts cover selected sports, economic, travel, weather and crypto series. Other contracts show market data and clearly marked scenarios. Historical checks do not establish a profitable trading advantage. News changes numerical estimates only through supported, verified inputs.

## Project map

| Folder | Purpose |
| --- | --- |
| [`web/`](web/) | Shared React and TypeScript app, research services and tests |
| [`azure/`](azure/) | Azure deployment configuration and maintenance workbench |
| [`cloudflare/`](cloudflare/) | DNS, HTTPS and the Workers frontend |
| [`components/`](components/) | Go depth replay, Java scoring and Ruby/MongoDB research receipts |
| [`connector/`](connector/) | Separate Python public-data adapter |
| [Python exporter](docs/python-research.md) | Public market snapshots and illustrative gaming/lodging spreadsheets |

The main deployment uses Next.js on Vercel, a Node.js backend on Railway and Supabase PostgreSQL. The Azure edition uses Container Apps, a private API and PostgreSQL, Key Vault and Azure Monitor. Cloudflare Workers builds the shared interface with OpenNext against the Railway backend.

## Run locally

Use Node.js 26.12.1:

```sh
cd web
npm ci
npm run dev -- --port 8768
```

Open [localhost:8768](http://localhost:8768). [Setup](web/docs/DEPLOYMENT.md) covers backend configuration. Secrets stay in private environment settings.

```sh
npm test
npm run typecheck
npm run build
```

[Research methods](web/docs/quant-research.md) · [Security](docs/SECURITY.md)

Paper portfolios are simulations. Browser-local positions remain on that device and origin; export them before clearing site data. Automatic position reviews run while the workspace is open.
