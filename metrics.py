from typing import Optional

import numpy as np
import pandas as pd


class GamingLodgingMetricsEngine:
    """Public quote statistics and illustrative sportsbook revenue sensitivities."""

    @staticmethod
    def american_odds_to_implied_prob(odds: Optional[float]) -> Optional[float]:
        """Convert American odds into their unadjusted implied probability."""
        try:
            odds = float(odds)
        except (TypeError, ValueError):
            return None
        if not np.isfinite(odds) or odds == 0:
            return None
        if odds > 0:
            return 100.0 / (odds + 100.0)
        return abs(odds) / (abs(odds) + 100.0)

    @staticmethod
    def compute_microstructure_metrics(df: pd.DataFrame) -> pd.DataFrame:
        """Measure quotes in cents and midpoint entropy in bits.

        Gross sportsbook-overround comparisons exclude exchange fees and depth.
        They describe different pricing measures and establish no executable saving.
        """
        out = df.copy()

        columns = [
            "yes_bid", "yes_ask", "no_bid", "no_ask", "last_price",
            "volume_24h", "open_interest", "traditional_osb_american_odds",
            "traditional_osb_overround_pct",
        ]
        for column in columns:
            values = out.get(column, pd.Series(np.nan, index=out.index))
            out[column] = pd.to_numeric(values, errors="coerce").astype(float)
            out[column] = out[column].where(np.isfinite(out[column]))

        bid, ask = out["yes_bid"], out["yes_ask"]
        bounded = bid.gt(0) & bid.lt(100) & ask.gt(0) & ask.lt(100)
        valid_quote = bounded & bid.le(ask)
        out["quote_status"] = np.select(
            [~bounded, bid.gt(ask), bid.eq(ask)],
            ["unavailable", "crossed", "locked"],
            default="two-sided",
        )
        out["mid_prob_pct"] = ((bid + ask) / 2.0).where(valid_quote)
        out["kalshi_spread_pct"] = (ask - bid).where(valid_quote)
        valid_no_ask = out["no_ask"].gt(0) & out["no_ask"].lt(100)
        out["kalshi_overround_pct"] = (ask + out["no_ask"] - 100.0).where(
            valid_quote & valid_no_ask
        )

        volume = out["volume_24h"].where(out["volume_24h"].ge(0))
        interest = out["open_interest"].where(out["open_interest"].gt(0))
        turnover = volume / interest
        out["turnover_velocity_ratio"] = turnover.where(np.isfinite(turnover)).round(4)

        odds = out["traditional_osb_american_odds"]
        implied = pd.Series(np.nan, index=out.index)
        positive = odds.gt(0)
        negative = odds.lt(0)
        implied.loc[positive] = 100.0 / (odds.loc[positive] + 100.0)
        implied.loc[negative] = odds.loc[negative].abs() / (odds.loc[negative].abs() + 100.0)
        out["osb_implied_prob_pct"] = (implied * 100).round(2)

        overround = out["traditional_osb_overround_pct"].where(
            out["traditional_osb_overround_pct"].between(0, 100)
        )
        out["gross_spread_vs_osb_vig_bps"] = (
            (overround - out["kalshi_spread_pct"]) * 100
        ).round(0)

        probability = out["mid_prob_pct"] / 100.0
        out["consensus_entropy"] = (
            -probability * np.log2(probability)
            -(1 - probability) * np.log2(1 - probability)
        ).round(4)
        return out

    @staticmethod
    def build_osb_sensitivity_table(
        base_annual_handle_bn: float = 48.0,
        base_structural_hold_pct: float = 10.5,
        ebitda_flowthrough_pct: float = 52.0,
    ) -> pd.DataFrame:
        """Illustrate handle and hold shocks to GGR and EBITDA.

        Input rates use percentage points. Output percentage cells use fractions.
        The scenarios are assumptions, with no fitted migration or causal estimate.
        """
        inputs = [base_annual_handle_bn, base_structural_hold_pct, ebitda_flowthrough_pct]
        if not all(isinstance(value, (int, float)) and np.isfinite(value) for value in inputs):
            raise ValueError("Sensitivity inputs must be finite numbers.")
        if base_annual_handle_bn < 0 or not 0 <= base_structural_hold_pct <= 100:
            raise ValueError("Use nonnegative handle and a base hold between 0 and 100 percent.")
        if not 0 <= ebitda_flowthrough_pct <= 100:
            raise ValueError("EBITDA flow-through must be between 0 and 100 percent.")
        handle_mm = base_annual_handle_bn * 1000
        if not np.isfinite(handle_mm):
            raise ValueError("Handle is too large to represent the scenario amounts.")

        rows = []
        base_ggr_mm = handle_mm * (base_structural_hold_pct / 100.0)
        for handle_shock in [0.0, -0.025, -0.05, -0.075, -0.10]:
            shocked_handle_bn = base_annual_handle_bn * (1.0 + handle_shock)
            for hold_shock_bps in [0, -25, -50, -75, -100]:
                shocked_hold = base_structural_hold_pct / 100.0 + hold_shock_bps / 10000.0
                implied_ggr_mm = shocked_handle_bn * 1000 * shocked_hold
                ggr_delta_mm = implied_ggr_mm - base_ggr_mm
                rows.append({
                    "Handle_Shock_Pct": handle_shock,
                    "Hold_Compression_Bps": hold_shock_bps,
                    "Implied_Handle_Bn": round(shocked_handle_bn, 2),
                    "Effective_Net_Hold_Pct": round(shocked_hold, 6),
                    "Implied_GGR_MM": round(implied_ggr_mm, 1),
                    "GGR_Variance_vs_Base_MM": round(ggr_delta_mm, 1),
                    "Adj_EBITDA_Impact_MM": round(ggr_delta_mm * ebitda_flowthrough_pct / 100.0, 1),
                })
        return pd.DataFrame(rows)
