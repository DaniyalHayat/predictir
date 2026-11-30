import logging
import math
import os
import re
import tempfile
from datetime import datetime, timezone
from decimal import Decimal, DecimalException
from pathlib import Path
from typing import Dict, Optional, Sequence

import pandas as pd

from .client import PredictirResearchClient
from .metrics import GamingLodgingMetricsEngine

logger = logging.getLogger(__name__)


def market_number(market, field, fixed_field, multiplier=1):
    key = fixed_field if fixed_field in market else field
    value = market.get(key)
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(Decimal(str(value)) * (multiplier if key == fixed_field else 1))
    except (DecimalException, ValueError, OverflowError):
        return None
    return number if math.isfinite(number) else None


def spreadsheet_text(value):
    if isinstance(value, str) and value.lstrip("\ufeff \t\r\n").startswith(("=", "+", "-", "@")):
        return "'" + value
    return value


class EquityResearchPipeline:
    """Export public market observations and an illustrative GGR/EBITDA sensitivity."""

    def __init__(
        self,
        output_dir: str = "outputs",
        use_live_api: bool = False,
        series_tickers: Optional[Sequence[str]] = None,
        limit: int = 50,
    ):
        if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1:
            raise ValueError("The market limit must be a positive integer.")
        if isinstance(series_tickers, str):
            raise ValueError("Pass series tickers as a sequence of exact tickers.")
        tickers = list(series_tickers or [])
        if any(not isinstance(ticker, str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,140}", ticker) for ticker in tickers):
            raise ValueError("Use exact series tickers.")
        self.series_tickers = list(dict.fromkeys(tickers))
        self.output_dir = output_dir
        self.use_live_api = use_live_api
        self.limit = limit
        self.client = PredictirResearchClient()

    def fetch_data(self) -> pd.DataFrame:
        if not self.use_live_api:
            records = self.client.generate_sample_sector_dataset()
            return pd.DataFrame(records).assign(data_mode="synthetic", source_url=None, retrieved_at=None)

        logger.info("Fetching public market data%s", " for selected series" if self.series_tickers else "")
        records = {}
        for series in self.series_tickers or [None]:
            metadata = self.client.get_series(series) if series else {}
            markets = self.client.get_active_markets(series_ticker=series, limit=self.limit)
            if series and not markets:
                raise ValueError(f"No open markets were returned for series {series}.")
            retrieved_at = datetime.now(timezone.utc).isoformat()
            for market in markets:
                ticker = market.get("ticker")
                if not isinstance(ticker, str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,140}", ticker):
                    raise ValueError("The API returned a market without a valid ticker.")
                event_ticker = market.get("event_ticker") or ""
                if not isinstance(event_ticker, str):
                    raise ValueError("The API returned an invalid event ticker.")
                if series and not event_ticker.startswith(series + "-"):
                    raise ValueError("The API returned a market outside the requested series.")
                records[ticker] = {
                    "ticker": ticker,
                    "title": market.get("title"),
                    "event_ticker": event_ticker,
                    "series_ticker": series or event_ticker.split("-")[0] or None,
                    "category": metadata.get("category") or market.get("category") or "Unclassified",
                    "equity_readthrough": None,
                    **{field: market_number(market, field, field + "_dollars", 100)
                       for field in ["yes_bid", "yes_ask", "no_bid", "no_ask", "last_price"]},
                    **{field: market_number(market, field, field + "_fp")
                       for field in ["volume_24h", "open_interest"]},
                    "close_time": market.get("close_time"),
                    "traditional_osb_american_odds": None,
                    "traditional_osb_overround_pct": None,
                    "data_mode": "live",
                    "source_url": self.client.BASE_URL + "/markets/" + ticker,
                    "retrieved_at": retrieved_at,
                }
        if not records:
            raise ValueError("No open markets were returned for the requested coverage.")
        return pd.DataFrame(records.values())

    def run(self) -> Dict[str, str]:
        raw_df = self.fetch_data()
        enriched_df = GamingLodgingMetricsEngine.compute_microstructure_metrics(raw_df)
        sensitivity_df = GamingLodgingMetricsEngine.build_osb_sensitivity_table()

        sensitivity_df["Scenario_Basis"] = "Illustrative assumptions"
        os.makedirs(self.output_dir, exist_ok=True)
        timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")

        with tempfile.TemporaryDirectory(prefix=".predictir-", dir=self.output_dir) as staging:
            run_id = timestamp + "_" + Path(staging).name.removeprefix(".predictir-")
            csv_name = f"predictir_gaming_lodging_monitor_{run_id}.csv"
            excel_name = f"Predictir_Gaming_Lodging_Tracker_{run_id}.xlsx"
            csv_path = Path(self.output_dir) / csv_name
            excel_path = Path(self.output_dir) / excel_name
            enriched_df.map(spreadsheet_text).to_csv(Path(staging) / csv_name, index=False)
            self._export_institutional_excel(enriched_df, sensitivity_df, str(Path(staging) / excel_name))
            (Path(staging) / csv_name).replace(csv_path)
            try:
                (Path(staging) / excel_name).replace(excel_path)
            except OSError:
                csv_path.unlink()
                raise

        return {"csv_path": str(csv_path), "excel_path": str(excel_path)}

    @staticmethod
    def _export_institutional_excel(
        market_df: pd.DataFrame,
        sensitivity_df: pd.DataFrame,
        excel_path: str
    ) -> None:
        formats = {
            "Handle_Shock_Pct": '0.0%;[Red](0.0%);0.0%',
            "Effective_Net_Hold_Pct": '0.0%',
            "Hold_Compression_Bps": '+0" bps";-0" bps";0" bps"',
            "gross_spread_vs_osb_vig_bps": '+0" bps";-0" bps";0" bps"',
            "turnover_velocity_ratio": '0.0000',
            "consensus_entropy": '0.0000',
        }
        with pd.ExcelWriter(excel_path, engine="openpyxl") as writer:
            for name, frame in [
                ("High_Freq_Market_Monitor", market_df),
                ("OSB_GGR_EBITDA_Sensitivity", sensitivity_df),
            ]:
                frame.to_excel(writer, sheet_name=name, index=False)
                sheet = writer.sheets[name]
                sheet.freeze_panes = "A2"
                sheet.auto_filter.ref = sheet.dimensions
                for cells in sheet.columns:
                    header = cells[0].value
                    number_format = formats.get(header)
                    if header.endswith(("_MM", "_Bn")):
                        number_format = '$#,##0.0;[Red]($#,##0.0);$0.0'
                    elif header.endswith("_pct"):
                        number_format = '0.00"%"'
                    for cell in cells[1:]:
                        if isinstance(cell.value, str):
                            cell.data_type = "s"
                        if number_format and cell.data_type == "n":
                            cell.number_format = number_format
                    widths = [len(str(cells[0].value))]
                    widths.extend(12 if isinstance(cell.value, (int, float)) else len(str(cell.value or ""))
                                  for cell in cells[1:])
                    sheet.column_dimensions[cells[0].column_letter].width = min(60, max(14, max(widths) + 2))
