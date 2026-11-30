import importlib.util
from pathlib import Path
import unittest

import numpy as np
import pandas as pd


spec = importlib.util.spec_from_file_location("research_metrics", Path(__file__).resolve().parents[1] / "metrics.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
Metrics = module.GamingLodgingMetricsEngine


def quote(**changes):
    return {
        "yes_bid": 40, "yes_ask": 42, "no_bid": 58, "no_ask": 60,
        "volume_24h": 100, "open_interest": 200,
        "traditional_osb_american_odds": None, "traditional_osb_overround_pct": None,
        **changes,
    }


class MetricsTests(unittest.TestCase):
    def test_live_rows_with_no_sportsbook_comparison_keep_valid_quotes(self):
        frame = pd.DataFrame([quote(), quote(yes_bid=30, yes_ask=35)])
        result = Metrics.compute_microstructure_metrics(frame)
        self.assertEqual(result["mid_prob_pct"].tolist(), [41, 32.5])
        self.assertTrue(result["gross_spread_vs_osb_vig_bps"].isna().all())
        self.assertTrue(result["osb_implied_prob_pct"].isna().all())

    def test_numeric_strings_are_normalized_without_mutating_the_input(self):
        frame = pd.DataFrame([quote(yes_bid="49.5", yes_ask="50.5", volume_24h="125.50", open_interest="250")])
        original = frame.copy(deep=True)
        result = Metrics.compute_microstructure_metrics(frame)
        pd.testing.assert_frame_equal(frame, original)
        self.assertEqual(result.loc[0, "mid_prob_pct"], 50)
        self.assertEqual(result.loc[0, "consensus_entropy"], 1)
        self.assertEqual(result.loc[0, "turnover_velocity_ratio"], .502)

    def test_missing_zero_crossed_and_nonfinite_quotes_have_no_probability(self):
        rows = [
            quote(yes_bid=None), quote(yes_ask=""), quote(yes_bid="missing"),
            quote(yes_bid=0, yes_ask=0), quote(yes_bid=60, yes_ask=40),
            quote(yes_bid=-1), quote(yes_ask=101), quote(yes_bid=np.inf),
            quote(yes_ask=-np.inf), quote(yes_ask=100),
        ]
        result = Metrics.compute_microstructure_metrics(pd.DataFrame(rows))
        for column in ["mid_prob_pct", "consensus_entropy", "kalshi_spread_pct", "kalshi_overround_pct", "gross_spread_vs_osb_vig_bps"]:
            self.assertTrue(result[column].isna().all(), column)
        self.assertEqual(result.loc[4, "quote_status"], "crossed")

    def test_positive_locked_quotes_and_subcent_extremes_keep_their_values(self):
        frame = pd.DataFrame([quote(yes_bid=50, yes_ask=50), quote(yes_bid=.001, yes_ask=.002)])
        result = Metrics.compute_microstructure_metrics(frame)
        self.assertEqual(result.loc[0, "quote_status"], "locked")
        self.assertEqual(result.loc[0, "kalshi_spread_pct"], 0)
        self.assertEqual(result.loc[0, "consensus_entropy"], 1)
        self.assertEqual(result.loc[1, "mid_prob_pct"], .0015)
        self.assertGreater(result.loc[1, "consensus_entropy"], 0)

    def test_turnover_is_unknown_for_missing_zero_or_negative_interest(self):
        frame = pd.DataFrame([quote(open_interest=None), quote(open_interest=0), quote(open_interest=-1), quote(volume_24h=-1), quote(volume_24h=1e308, open_interest=1e-308)])
        self.assertTrue(Metrics.compute_microstructure_metrics(frame)["turnover_velocity_ratio"].isna().all())

    def test_gross_comparison_and_complementary_book_identity_are_explicit(self):
        frame = pd.DataFrame([quote(traditional_osb_overround_pct=4.5, traditional_osb_american_odds=-110)])
        result = Metrics.compute_microstructure_metrics(frame)
        self.assertEqual(result.loc[0, "gross_spread_vs_osb_vig_bps"], 250)
        self.assertNotIn("vig_savings_vs_osb_bps", result)
        self.assertEqual(result.loc[0, "kalshi_spread_pct"], result.loc[0, "kalshi_overround_pct"])
        self.assertEqual(result.loc[0, "osb_implied_prob_pct"], 52.38)

    def test_odds_conversion_matches_scalar_formula_and_rejects_missing_values(self):
        odds = [100, 240, -110, -240, 0, None, np.nan, np.inf, "invalid"]
        frame = pd.DataFrame([quote(traditional_osb_american_odds=value) for value in odds])
        result = Metrics.compute_microstructure_metrics(frame)["osb_implied_prob_pct"]
        for index, value in enumerate(odds):
            expected = Metrics.american_odds_to_implied_prob(value)
            if expected is None:
                self.assertTrue(pd.isna(result.iloc[index]))
            else:
                self.assertEqual(result.iloc[index], round(expected * 100, 2))

    def test_empty_frame_returns_empty_numeric_columns(self):
        result = Metrics.compute_microstructure_metrics(pd.DataFrame())
        self.assertTrue(result.empty)
        self.assertIn("mid_prob_pct", result)

    def test_sensitivity_rates_are_numeric_and_preserve_scenario_arithmetic(self):
        result = Metrics.build_osb_sensitivity_table()
        self.assertTrue(all(pd.api.types.is_numeric_dtype(kind) for kind in result.dtypes))
        self.assertEqual(len(result), 25)
        self.assertEqual(result.iloc[0]["Effective_Net_Hold_Pct"], .105)
        self.assertEqual(result.iloc[0]["Implied_GGR_MM"], 5040)
        worst = result.iloc[-1]
        self.assertEqual(worst["Handle_Shock_Pct"], -.10)
        self.assertEqual(worst["Hold_Compression_Bps"], -100)
        self.assertEqual(worst["Implied_GGR_MM"], 4104)
        self.assertEqual(worst["Adj_EBITDA_Impact_MM"], -486.7)

    def test_sensitivity_allows_operator_losses_under_a_hold_shock(self):
        result = Metrics.build_osb_sensitivity_table(base_structural_hold_pct=.5)
        self.assertEqual(result.iloc[-1]["Effective_Net_Hold_Pct"], -.005)
        self.assertLess(result.iloc[-1]["Implied_GGR_MM"], 0)

    def test_sensitivity_rejects_inputs_that_produce_invalid_scenarios(self):
        for values in [(-1, 10.5, 52), (48, -1, 52), (48, 101, 52), (48, 10.5, -1), (48, 10.5, 101), (np.inf, 10.5, 52), (1e308, 10.5, 52)]:
            with self.subTest(values=values), self.assertRaises(ValueError):
                Metrics.build_osb_sensitivity_table(*values)


if __name__ == "__main__":
    unittest.main()
