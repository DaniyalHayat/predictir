import importlib.util
import math
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

import pandas as pd
import requests
from openpyxl import load_workbook

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("export_pipeline", ROOT / "__init__.py", submodule_search_locations=[str(ROOT)])
package = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = package
spec.loader.exec_module(package)
from export_pipeline.pipeline import EquityResearchPipeline, market_number


def market(ticker="FIXTURE-EVENT-YES"):
    return {
        "ticker": ticker,
        "event_ticker": "FIXTURE-EVENT",
        "title": "Illustrative fixture outcome",
        "yes_bid_dollars": "0.4215",
        "yes_ask_dollars": "0.4400",
        "no_bid_dollars": "0.5600",
        "no_ask_dollars": "0.5785",
        "last_price_dollars": "0.4300",
        "volume_24h_fp": "1234.25",
        "open_interest_fp": "5000.50",
    }


class ExportPipelineTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.output = Path(self.directory.name) / "exports"

    def pipeline(self, **settings):
        value = EquityResearchPipeline(str(self.output), **settings)
        self.addCleanup(value.client.session.close)
        return value

    def test_current_live_payload_survives_the_entire_export(self):
        value = self.pipeline(use_live_api=True)
        value.client.get_active_markets = Mock(return_value=[market()])
        paths = value.run()
        frame = pd.read_csv(paths["csv_path"])
        row = frame.iloc[0]
        self.assertAlmostEqual(row.yes_bid, 42.15)
        self.assertEqual(row.yes_ask, 44)
        self.assertEqual(row.volume_24h, 1234.25)
        self.assertEqual(row.open_interest, 5000.5)
        self.assertEqual(row.data_mode, "live")
        self.assertEqual(row.category, "Unclassified")
        self.assertTrue(pd.isna(row.equity_readthrough))
        self.assertTrue(pd.isna(row.gross_spread_vs_osb_vig_bps))
        self.assertEqual(row.source_url, value.client.BASE_URL + "/markets/FIXTURE-EVENT-YES")
        self.assertIsNotNone(pd.to_datetime(row.retrieved_at, utc=True))
        self.assertAlmostEqual(row.mid_prob_pct, 43.075)
        self.assertTrue(Path(paths["excel_path"]).is_file())

    def test_selected_series_get_exact_metadata_and_their_own_limits(self):
        value = self.pipeline(use_live_api=True, series_tickers=["FIXTURE", "OTHER", "FIXTURE"], limit=3)
        value.client.get_series = Mock(side_effect=[{"category": "Travel"}, {"category": "Economics"}])
        other = {**market("OTHER-EVENT-YES"), "event_ticker": "OTHER-EVENT"}
        value.client.get_active_markets = Mock(side_effect=[[market()], [other]])
        frame = value.fetch_data()
        self.assertEqual(list(frame.category), ["Travel", "Economics"])
        self.assertEqual(list(frame.series_ticker), ["FIXTURE", "OTHER"])
        self.assertEqual(value.client.get_active_markets.call_args_list[0].kwargs, {"series_ticker": "FIXTURE", "limit": 3})
        self.assertEqual(value.client.get_active_markets.call_count, 2)

    def test_unrelated_series_and_invalid_market_identity_are_rejected(self):
        value = self.pipeline(use_live_api=True, series_tickers=["OTHER"])
        value.client.get_series = Mock(return_value={"category": "Travel"})
        for record in [market(), {**market(), "ticker": "bad/ticker"}]:
            value.client.get_active_markets = Mock(return_value=[record])
            with self.assertRaises(ValueError):
                value.fetch_data()

    def test_live_failures_and_empty_responses_never_substitute_examples(self):
        value = self.pipeline(use_live_api=True)
        value.client.generate_sample_sector_dataset = Mock()
        for failure in [requests.HTTPError("fixture rate limit"), RuntimeError("fixture internal bug")]:
            value.client.get_active_markets = Mock(side_effect=failure)
            with self.assertRaises(type(failure)):
                value.run()
        value.client.get_active_markets = Mock(return_value=[])
        with self.assertRaisesRegex(ValueError, "No open markets"):
            value.run()
        value.client.generate_sample_sector_dataset.assert_not_called()
        self.assertFalse(self.output.exists())

    def test_an_empty_selected_series_cannot_silently_reduce_coverage(self):
        other = {**market("OTHER-EVENT-YES"), "event_ticker": "OTHER-EVENT"}
        for batches, missing in [([[market()], []], "OTHER"), ([[], [other]], "FIXTURE")]:
            with self.subTest(missing=missing):
                value = self.pipeline(use_live_api=True, series_tickers=["FIXTURE", "OTHER"])
                value.client.get_series = Mock(return_value={"category": "Travel"})
                value.client.get_active_markets = Mock(side_effect=batches)
                with self.assertRaisesRegex(ValueError, missing):
                    value.run()
                self.assertFalse(self.output.exists())

    def test_missing_fixed_values_do_not_fall_back_to_old_prices(self):
        self.assertIsNone(market_number({"yes_bid_dollars": None, "yes_bid": 50}, "yes_bid", "yes_bid_dollars", 100))
        for value in [None, True, "bad", "Infinity", "NaN", "1e99999999"]:
            self.assertIsNone(market_number({"yes_bid_dollars": value}, "yes_bid", "yes_bid_dollars", 100))
        self.assertEqual(market_number({"yes_bid": 50}, "yes_bid", "yes_bid_dollars", 100), 50)

    def test_missing_live_quotes_export_as_missing_metrics(self):
        value = self.pipeline(use_live_api=True)
        record = {**market(), "yes_bid_dollars": None, "yes_ask_dollars": None}
        value.client.get_active_markets = Mock(return_value=[record])
        row = pd.read_csv(value.run()["csv_path"]).iloc[0]
        self.assertTrue(math.isnan(row.mid_prob_pct))
        self.assertTrue(math.isnan(row.consensus_entropy))

    def test_synthetic_mode_and_sensitivity_remain_explicit(self):
        value = self.pipeline()
        frame = value.fetch_data()
        self.assertEqual(set(frame.data_mode), {"synthetic"})
        self.assertTrue(frame.source_url.isna().all())
        self.assertTrue(frame.retrieved_at.isna().all())

    def test_repeated_runs_preserve_previous_files_and_share_a_run_id(self):
        value = self.pipeline()
        first = value.run()
        original = Path(first["csv_path"]).read_bytes()
        second = value.run()
        self.assertNotEqual(first["csv_path"], second["csv_path"])
        self.assertNotEqual(first["excel_path"], second["excel_path"])
        self.assertEqual(Path(first["csv_path"]).read_bytes(), original)
        for paths in [first, second]:
            csv_id = Path(paths["csv_path"]).stem.removeprefix("predictir_gaming_lodging_monitor_")
            excel_id = Path(paths["excel_path"]).stem.removeprefix("Predictir_Gaming_Lodging_Tracker_")
            self.assertEqual(csv_id, excel_id)

    def test_failed_workbook_creation_leaves_no_partial_export(self):
        value = self.pipeline()
        with patch.object(value, "_export_institutional_excel", side_effect=OSError("fixture disk failure")):
            with self.assertRaises(OSError):
                value.run()
        self.assertEqual(list(self.output.iterdir()), [])

    def test_excel_preserves_numbers_formats_and_literal_source_text(self):
        value = self.pipeline(use_live_api=True)
        value.client.get_active_markets = Mock(return_value=[{**market(), "title": "=1+1"}])
        workbook = load_workbook(value.run()["excel_path"])
        self.addCleanup(workbook.close)
        markets = workbook["High_Freq_Market_Monitor"]
        columns = {cell.value: cell.column for cell in markets[1]}
        self.assertEqual(markets.cell(2, columns["title"]).data_type, "s")
        self.assertEqual(markets.cell(2, columns["yes_bid"]).value, 42.15)
        for sheet in workbook:
            self.assertEqual(sheet.freeze_panes, "A2")
            self.assertTrue(sheet["A1"].font.bold)
            self.assertIsNotNone(sheet.auto_filter.ref)
            self.assertLessEqual(max(d.width for d in sheet.column_dimensions.values()), 60)
        sensitivity = workbook["OSB_GGR_EBITDA_Sensitivity"]
        self.assertEqual(sensitivity["A7"].value, -0.025)
        self.assertEqual(sensitivity["A7"].data_type, "n")
        self.assertIn("%", sensitivity["A7"].number_format)
        self.assertEqual(sensitivity["B3"].value, -25)
        self.assertIn("bps", sensitivity["B3"].number_format)
        self.assertEqual(sensitivity["D2"].value, 0.105)
        self.assertEqual(sensitivity.cell(2, sensitivity.max_column).value, "Illustrative assumptions")

    def test_csv_source_text_is_literal_while_quotes_remain_numeric(self):
        value = self.pipeline(use_live_api=True)
        for title in ["=1+1", " +1+1", "\t@SUM(1)", "-1"]:
            with self.subTest(title=title):
                value.client.get_active_markets = Mock(return_value=[{**market(), "title": title}])
                self.assertEqual(value.fetch_data().iloc[0].title, title)
                frame = pd.read_csv(value.run()["csv_path"])
                self.assertEqual(frame.iloc[0].title, "'" + title)
                self.assertAlmostEqual(frame.iloc[0].yes_bid, 42.15)

    def test_invalid_options_fail_before_creating_the_output_directory(self):
        for settings in [{"limit": 0}, {"limit": True}, {"series_tickers": "FIXTURE"}, {"series_tickers": ["bad/ticker"]}]:
            with self.subTest(settings=settings), self.assertRaises(ValueError):
                self.pipeline(**settings)
        self.assertFalse(self.output.exists())
