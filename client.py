import time
import logging
import math
import re
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from email.utils import parsedate_to_datetime
from typing import Dict, List, Optional, Any
import requests

logger = logging.getLogger(__name__)


class PredictirResearchClient:
    """Read public Kalshi markets, order books and trades with bounded retries."""

    BASE_URL = "https://external-api.kalshi.com/trade-api/v2"
    MAX_PAGES = 100

    def __init__(self, api_key: Optional[str] = None, timeout: int = 10):
        if api_key:
            raise ValueError("This public-data client does not accept API keys. Remove api_key.")
        if not isinstance(timeout, (int, float)) or isinstance(timeout, bool) or not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("timeout must be a positive number.")
        self.session = requests.Session()
        self.timeout = timeout
        headers = {
            "Accept": "application/json",
            "Content-Type": "application/json",
            "User-Agent": "EquityResearch-GamingLodging-Monitor/1.0"
        }
        self.session.headers.update(headers)

    @staticmethod
    def _retry_delay(response: requests.Response, attempt: int) -> float:
        value = response.headers.get("Retry-After", "")
        try:
            delay = float(value)
        except (TypeError, ValueError):
            try:
                retry_at = parsedate_to_datetime(value)
                if retry_at.tzinfo is None:
                    retry_at = retry_at.replace(tzinfo=timezone.utc)
                delay = (retry_at - datetime.now(timezone.utc)).total_seconds()
            except (TypeError, ValueError, OverflowError):
                delay = 2 ** attempt
        if not math.isfinite(delay) or delay < 0:
            delay = 2 ** attempt
        return delay

    def _get(self, endpoint: str, params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        url = f"{self.BASE_URL}/{endpoint.lstrip('/')}"
        for attempt in range(3):
            try:
                response = self.session.get(url, params=params, timeout=self.timeout)
            except (requests.ConnectionError, requests.Timeout):
                if attempt == 2:
                    raise
                logger.warning("Public API connection failed; retrying.")
                time.sleep(2 ** attempt)
                continue
            if response.status_code == 429 or 500 <= response.status_code < 600:
                if attempt == 2:
                    response.raise_for_status()
                sleep_time = self._retry_delay(response, attempt)
                if sleep_time > 60:
                    response.raise_for_status()
                logger.warning("Public API returned HTTP %s; retrying in %s seconds.", response.status_code, sleep_time)
                time.sleep(sleep_time)
                continue
            response.raise_for_status()
            try:
                data = response.json()
            except ValueError:
                raise ValueError("Public API returned invalid JSON.") from None
            if not isinstance(data, dict):
                raise ValueError("Public API returned a non-object response.")
            return data
        raise RuntimeError("Public API request attempts exhausted.")

    @staticmethod
    def _ticker(value: str) -> str:
        if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,140}", value):
            raise ValueError("Use an exact market or series ticker.")
        return value

    @staticmethod
    def _records(data: Dict[str, Any], name: str) -> List[Dict[str, Any]]:
        rows = data.get(name)
        if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
            raise ValueError(f"Public API returned an invalid {name} list.")
        return rows

    def get_active_markets(
        self,
        series_ticker: Optional[str] = None,
        status: str = "open",
        limit: int = 100
    ) -> List[Dict[str, Any]]:
        """Fetches active prediction markets with pagination support."""
        if type(limit) is not int or limit <= 0:
            raise ValueError("limit must be a positive integer.")
        if status not in {"unopened", "open", "paused", "closed", "settled"}:
            raise ValueError("Choose a supported market status.")
        if series_ticker is not None:
            self._ticker(series_ticker)
        markets: List[Dict[str, Any]] = []
        cursor: Optional[str] = None
        seen_tickers = set()
        seen_cursors = set()

        for _ in range(self.MAX_PAGES):
            params: Dict[str, Any] = {"limit": min(1000, limit - len(markets)), "status": status}
            if series_ticker:
                params["series_ticker"] = series_ticker
            if cursor:
                params["cursor"] = cursor

            data = self._get("/markets", params=params)
            batch = self._records(data, "markets")
            before = len(markets)
            for market in batch:
                ticker = self._ticker(market.get("ticker"))
                if ticker not in seen_tickers:
                    markets.append(market)
                    seen_tickers.add(ticker)

            cursor = data.get("cursor")
            if cursor is not None and not isinstance(cursor, str):
                raise ValueError("Public API returned an invalid pagination cursor.")
            if not cursor or len(markets) >= limit:
                return markets[:limit]
            if cursor in seen_cursors or len(markets) == before:
                raise ValueError("Public API pagination did not advance.")
            seen_cursors.add(cursor)
        raise ValueError("Market scan reached its page limit. Narrow the series filter.")

    def get_series(self, series_ticker: str) -> Dict[str, Any]:
        """Read the exchange's series title and category."""
        ticker = self._ticker(series_ticker)
        series = self._get(f"/series/{ticker}").get("series")
        if not isinstance(series, dict) or series.get("ticker") != ticker:
            raise ValueError("Public API returned mismatched series metadata.")
        return series

    def get_orderbook(self, ticker: str, depth: int = 10) -> Dict[str, Any]:
        """Return public YES/NO bid levels in cents and contract quantities."""
        self._ticker(ticker)
        if type(depth) is not int or not 0 <= depth <= 100:
            raise ValueError("depth must be an integer between 0 and 100.")
        data = self._get(f"/markets/{ticker}/orderbook", params={"depth": depth})
        fixed_point = "orderbook_fp" in data
        raw = data.get("orderbook_fp" if fixed_point else "orderbook")
        if not isinstance(raw, dict):
            raise ValueError("Public API returned an invalid order book.")
        result = {}
        for side in ("yes", "no"):
            levels = raw.get(side + "_dollars" if fixed_point else side)
            if not isinstance(levels, list):
                raise ValueError("Public API returned invalid bid levels.")
            normalized = []
            for level in levels:
                if not isinstance(level, list) or len(level) != 2 or any(isinstance(value, bool) for value in level):
                    raise ValueError("Public API returned an invalid bid level.")
                try:
                    price, quantity = (Decimal(str(value)) for value in level)
                except InvalidOperation:
                    raise ValueError("Public API returned nonnumeric bid levels.") from None
                ceiling = 1 if fixed_point else 100
                if not price.is_finite() or not quantity.is_finite() or not 0 <= price <= ceiling or quantity <= 0:
                    raise ValueError("Public API returned out-of-range bid levels.")
                price_cents = float(price * 100 if fixed_point else price)
                contracts = float(quantity)
                if not math.isfinite(contracts):
                    raise ValueError("Public API returned out-of-range bid quantity.")
                normalized.append([price_cents, contracts])
            result[side] = sorted(normalized)
        return result

    def get_market_trades(self, ticker: str, limit: int = 100) -> List[Dict[str, Any]]:
        """Fetches recent executions from the public trade tape for volume velocity metrics."""
        self._ticker(ticker)
        if type(limit) is not int or not 1 <= limit <= 1000:
            raise ValueError("Trade limit must be an integer between 1 and 1000.")
        data = self._get("/markets/trades", params={"ticker": ticker, "limit": limit})
        return self._records(data, "trades")

    @staticmethod
    def generate_sample_sector_dataset() -> List[Dict[str, Any]]:
        """
        Generates an illustrative dataset across Gaming (OSB Sports/Events)
        and Lodging (TSA Travel / Macro Consumer) verticals for offline Excel modeling
        and deterministic unit testing.
        """
        return [
            {
                "ticker": "KXNFL-SB61-KC",
                "title": "Kansas City to win Pro Football Championship",
                "category": "Sports / OSB Comp",
                "equity_readthrough": "DKNG, FLUT, MGM, CZR",
                "yes_bid": 18,
                "yes_ask": 19,
                "no_bid": 81,
                "no_ask": 82,
                "last_price": 19,
                "volume_24h": 485200,
                "open_interest": 2140500,
                "traditional_osb_american_odds": +400,  # 20.0% implied + ~4.8% sportsbook vig
                "traditional_osb_overround_pct": 4.76,
            },
            {
                "ticker": "KXNBA-FINALS-BOS",
                "title": "Boston to win Pro Basketball Finals",
                "category": "Sports / OSB Comp",
                "equity_readthrough": "DKNG, FLUT, PENN",
                "yes_bid": 26,
                "yes_ask": 27,
                "no_bid": 73,
                "no_ask": 74,
                "last_price": 27,
                "volume_24h": 312900,
                "open_interest": 1490000,
                "traditional_osb_american_odds": +245,  # 29.0% implied
                "traditional_osb_overround_pct": 4.92,
            },
            {
                "ticker": "KXTSA-THROUGHPUT-3M",
                "title": "TSA Daily Passenger Throughput > 3.0M Peak",
                "category": "Travel & Lodging Demand",
                "equity_readthrough": "MAR, HLT, H, HST, RHP",
                "yes_bid": 64,
                "yes_ask": 66,
                "no_bid": 34,
                "no_ask": 36,
                "last_price": 65,
                "volume_24h": 94500,
                "open_interest": 410200,
                "traditional_osb_american_odds": None,
                "traditional_osb_overround_pct": None,
            },
            {
                "ticker": "KXCPI-YOY-ABOVE-2.5",
                "title": "US Headline CPI YoY > 2.5% (Discretionary Spend Proxy)",
                "category": "Macro / Consumer Discretionary",
                "equity_readthrough": "WYNN, LVS, CCL, RCL",
                "yes_bid": 41,
                "yes_ask": 43,
                "no_bid": 57,
                "no_ask": 59,
                "last_price": 42,
                "volume_24h": 620100,
                "open_interest": 3890000,
                "traditional_osb_american_odds": None,
                "traditional_osb_overround_pct": None,
            },
            {
                "ticker": "KXF1-LASVEGAS-ATTEND",
                "title": "Las Vegas Strip Q4 Major Event Peak Demand Index",
                "category": "Las Vegas Strip / Integrated Resorts",
                "equity_readthrough": "MGM, CZR, WYNN, VICI",
                "yes_bid": 71,
                "yes_ask": 73,
                "no_bid": 27,
                "no_ask": 29,
                "last_price": 72,
                "volume_24h": 142000,
                "open_interest": 580000,
                "traditional_osb_american_odds": -240,
                "traditional_osb_overround_pct": 4.55,
            },
        ]
