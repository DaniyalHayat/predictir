# Predictir

**Market research and paper trading**

Compare live exchange prices with independent forecasts, inspect the evidence, and practise with a paper portfolio.

[Open Predictir](https://predictir.dev)

Enter the workspace without an invitation or owner approval. Start with a guest paper portfolio; signing in is optional. Predictir accounts belong to this app only.

![Predictir workspace with live contracts, YES and NO prices, model probabilities, price history and order-book depth](docs/screenshots/market-workspace.png)

**Live discovery and research.** Browse up to 20 active contracts sampled by traded volume, two-sided depth and spread, switch between nine categories, or open an exact exchange ticker or link. Compare market-implied probabilities with supported model estimates and uncertainty.

**Ask Why and MCP.** Ask whether an entry makes sense, inspect its all-in break-even, and follow the cited sources. Contract-scoped MCP tools retrieve rules, current depth, research and evidence without access to brokerage accounts. The captured answer below is a computed trade view; optional model-generated explanations use a separate path.

<img src="docs/screenshots/mcp-trade-view.png" width="500" alt="Ask Why explains a 70-cent quote, 72-cent estimated entry cost and break-even, with four linked sources from a real MCP response" />

<details>
<summary>Order-book depth and dated evidence</summary>

The native exchange stream supplies bid/ask depth and quantities in contracts. Source records keep settlement rules, provider coverage and retrieval timestamps visible.

![Seven levels of live YES bid and ask depth, with contract quantities and the native exchange stream label](docs/screenshots/order-book.png)

![Dated source records for exchange rules, market metadata, order-book observations, ESPN schedules and event availability](docs/screenshots/evidence-sources.png)

</details>

**Paper execution flow.** Choose a side, quantity and loss budget. Recording a buy rechecks the quote, estimates fees and available fills, then updates the paper cash balance and ledger.

![A recorded ten-contract paper fill for $6.86 including fees, with updated cash and open cost basis](docs/screenshots/paper-fill.png)

<details>
<summary>Follow the position through valuation and exit</summary>

The captured guest walkthrough buys 10 contracts for $6.86, marks the position against executable bids, then closes for $6.44 net of modeled exit fees. The ledger records a $0.42 loss and returns the remaining cash to the paper account.

![Guest portfolio showing ten open paper contracts, executable bid-side value, cost basis and unrealized P/L](docs/screenshots/paper-portfolio.png)

![The same paper position closed at observed bids, with zero remaining basis and a recorded $0.42 realized loss](docs/screenshots/paper-exit.png)

</details>

<details>
<summary>Execution lab: compare cost, timing and inventory risk</summary>

Compare a risk-aware schedule with an even-paced benchmark under the same assumptions. Inspect estimated fills, fees, execution cost and inventory risk; export the scenario for review. Execution assumptions stay separate from the outcome forecast.

![Execution lab showing an observed-book fill estimate and side-by-side schedule costs and risk](docs/screenshots/execution-lab.png)

</details>

Screenshots captured November 30–December 1, 2026. Prices change; all trading shown is simulated.

Independent forecasts cover selected sports, economic, travel, weather and crypto series. Other contracts show market data and clearly marked scenarios. Historical checks do not establish a profitable trading advantage. News changes numerical estimates only through supported, verified inputs.

## Behind the interface

Implementation diagram for the primary deployment and Workers frontend target:

```mermaid
flowchart TD
    UI["Next.js frontend<br/>Vercel or Cloudflare Workers"] --> API["Railway API<br/>order-book stream + shared cache"]
    UI --> ASK["Ask Why<br/>contract-scoped MCP client"]
    ASK --> MCP["Railway MCP tools<br/>contract · research · evidence · execution"]
    ASK -. optional explanation .-> AI["AI Gateway<br/>Gemini"]
    MCP --> API
    SOURCES["Exchange + public source providers"] --> API
    WORKER["Durable ingestion worker<br/>leased jobs + bounded retries"] --> SOURCES
    API --> DB["PostgreSQL<br/>typed observations · jobs · source lineage"]
    WORKER --> DB
    WORKER --> ARCHIVE["Private evidence objects<br/>SHA-256 + gzip"]
```

- **Workers:** transactional claims use `FOR UPDATE SKIP LOCKED`; owner leases prevent stale completions. Failed jobs retry with bounded backoff, while `LISTEN/NOTIFY` wakes the ingestion loop.
- **Data engineering:** provider/content hashes deduplicate batches. Typed snapshots retain observation time and source lineage; constraints, GIN/BRIN indexes and RLS support storage and retrieval. Evidence search combines lexical ranking with optional 384-dimensional embeddings.
- **Account state:** guest paper ledgers stay local to their browser session. Saved account portfolios use PostgreSQL revision checks to detect competing updates.

<details>
<summary>Database relationships and implementation sources</summary>

Selected tables from the committed schema; this is a schema diagram, not a production database capture.

```mermaid
erDiagram
    ARCHIVES ||--o{ SOURCE_BATCHES : retains
    SOURCE_BATCHES ||--o{ MARKET_SNAPSHOTS : attributes
    SOURCE_BATCHES ||--o{ SOURCE_OBSERVATIONS : attributes
    ARCHIVES {
        text key PK
        char sha256
        text object_path
    }
    SOURCE_BATCHES {
        bigint id PK
        text provider
        text archive_key FK
        timestamptz source_as_of
        char sha256
    }
    MARKET_SNAPSHOTS {
        text ticker PK
        timestamptz observed_at PK
        bigint batch_id FK
        numeric yes_bid
        numeric yes_ask
    }
    SOURCE_OBSERVATIONS {
        text provider PK
        text entity PK
        text scope PK
        text metric PK
        date measurement_date PK
        bigint batch_id PK, FK
        numeric value
    }
```

[MCP tools](web/lib/workspace/mcp.mjs) · [Ingestion worker](web/cloud/pipeline.mjs) · [SQL schema](web/database/)

</details>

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
