# Python research exports

The root Python package exports public market observations to CSV and Excel. Its default mode generates labeled synthetic examples. The sensitivity sheet uses illustrative handle, hold and EBITDA assumptions.

Run from the parent of the `predictir` checkout.

```sh
python -m pip install -r predictir/requirements.txt
python -m predictir --output-dir outputs
python -m predictir --live --series KXTSAW --limit 25 --output-dir outputs
```

Choose current series from the exchange and repeat `--series` to compare several. `--limit` applies to each selected series. Without a series filter, live mode reads the general open-market listing. Series categories come from exchange metadata. Equity readthrough remains empty for live records.

Live failures and empty results stop the export, including an empty series in a multi-series request. Every record identifies its data mode. Live rows include the source URL and retrieval time. Listing quotes may lag the exchange. The separate order-book reader preserves subcent prices and fractional contract sizes.

The metrics use cents per $1 contract, percentage points and bits. Missing, zero-sided, crossed and out-of-range quotes have unavailable midpoint metrics. Positive locked quotes retain a zero spread. Midpoint entropy describes the quoted binary distribution. Forecast calibration requires observed outcomes and separate validation.

`gross_spread_vs_osb_vig_bps` compares sportsbook overround with the exchange spread before fees and depth. It is a descriptive comparison. An execution comparison requires matching outcomes, quantities, observation times and the applicable exchange fee schedule.

CSV and Excel filenames share a unique UTC run identifier. Spreadsheet text is treated literally. Excel keeps percentage scenarios and bps numeric, freezes the header, and enables filtering.

| Export change | Representation |
| --- | --- |
| `vig_savings_vs_osb_bps` | Renamed to `gross_spread_vs_osb_vig_bps` |
| `equity_Readthrough` | Renamed to `equity_readthrough` |
| `Handle_Shock_Pct`, `Effective_Net_Hold_Pct` | Numeric fractions with Excel percentage formats |
| `Hold_Compression_Bps` | Numeric basis points |
| `data_mode`, `source_url`, `retrieved_at`, `quote_status` | Source and data-quality fields |

Run the Python tests from the checkout.

```sh
python -m unittest discover -s tests -v
```

API behavior follows the exchange's [market data guide](https://docs.kalshi.com/getting_started/quick_start_market_data), [market schema](https://docs.kalshi.com/api-reference/market/get-markets), [fixed-point representation](https://docs.kalshi.com/getting_started/fixed_point_migration), and [order-book schema](https://docs.kalshi.com/api-reference/market/get-market-orderbook). Fees follow the published [fee schedule](https://kalshi.com/fee-schedule).
