import importlib.util
import json
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

import requests


SPEC = importlib.util.spec_from_file_location("public_data_client", Path(__file__).resolve().parents[1] / "client.py")
client_module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(client_module)
PredictirResearchClient = client_module.PredictirResearchClient


def response(status=200, data=None, headers=None):
    value = requests.Response()
    value.status_code = status
    value.url = "https://external-api.kalshi.com/trade-api/v2/markets"
    value._content = json.dumps({} if data is None else data).encode()
    value.headers.update(headers or {})
    return value


class PublicDataClientTests(unittest.TestCase):
    def setUp(self):
        self.client = PredictirResearchClient()
        self.addCleanup(self.client.session.close)
        self.sleep = patch.object(client_module.time, "sleep").start()
        self.addCleanup(patch.stopall)

    def test_public_client_uses_current_host_without_authentication(self):
        self.assertEqual(self.client.BASE_URL, "https://external-api.kalshi.com/trade-api/v2")
        self.assertNotIn("Authorization", self.client.session.headers)
        with self.assertRaisesRegex(ValueError, "does not accept API keys"):
            PredictirResearchClient(api_key="fixture")

    def test_rate_limit_exhaustion_raises_after_three_attempts_without_final_sleep(self):
        self.client.session.get = Mock(side_effect=[response(429), response(429), response(429)])
        with self.assertRaises(requests.HTTPError):
            self.client.get_active_markets()
        self.assertEqual(self.client.session.get.call_count, 3)
        self.assertEqual([call.args[0] for call in self.sleep.call_args_list], [1, 2])

    def test_retry_after_supports_seconds_dates_and_a_bounded_wait(self):
        now = datetime(2026, 11, 30, tzinfo=timezone.utc)
        for header, expected in [
            ("7", 7),
            ("garbage", 1),
            ("-1", 1),
            ("nan", 1),
            (format_datetime(now + timedelta(seconds=9), usegmt=True), 9),
        ]:
            with self.subTest(header=header), patch.object(client_module, "datetime") as clock:
                clock.now.return_value = now
                self.client.session.get = Mock(side_effect=[response(429, headers={"Retry-After": header}), response(data={"markets": []})])
                self.sleep.reset_mock()
                self.assertEqual(self.client.get_active_markets(), [])
                self.sleep.assert_called_once_with(expected)

    def test_long_retry_after_raises_without_retrying_before_the_server_deadline(self):
        self.client.session.get = Mock(return_value=response(429, headers={"Retry-After": "600"}))
        with self.assertRaises(requests.HTTPError):
            self.client.get_active_markets()
        self.client.session.get.assert_called_once()
        self.sleep.assert_not_called()

    def test_permanent_http_errors_are_not_retried(self):
        for code in [400, 401, 403, 404]:
            with self.subTest(status=code):
                self.client.session.get = Mock(return_value=response(code))
                self.sleep.reset_mock()
                with self.assertRaises(requests.HTTPError):
                    self.client.get_active_markets()
                self.client.session.get.assert_called_once()
                self.sleep.assert_not_called()

    def test_transient_http_and_connection_failures_recover(self):
        for error in [response(500), response(503), requests.Timeout(), requests.ConnectionError()]:
            with self.subTest(error=type(error).__name__):
                self.client.session.get = Mock(side_effect=[error, response(data={"markets": []})])
                self.sleep.reset_mock()
                self.assertEqual(self.client.get_active_markets(), [])
                self.assertEqual(self.client.session.get.call_count, 2)
                self.sleep.assert_called_once_with(1)

    def test_connection_exhaustion_preserves_the_failure(self):
        self.client.session.get = Mock(side_effect=requests.Timeout())
        with self.assertRaises(requests.Timeout):
            self.client.get_active_markets()
        self.assertEqual(self.client.session.get.call_count, 3)
        self.assertEqual(self.sleep.call_count, 2)

    def test_invalid_json_and_response_shapes_fail_without_retry(self):
        malformed = response()
        malformed._content = b"not json"
        for value in [malformed, response(data=[]), response(data={"markets": None}), response(data={"markets": [None]}), response(data={"markets": [{}]})]:
            with self.subTest(payload=value.content):
                self.client.session.get = Mock(return_value=value)
                self.sleep.reset_mock()
                with self.assertRaises(ValueError):
                    self.client.get_active_markets()
                self.client.session.get.assert_called_once()
                self.sleep.assert_not_called()

    def test_large_scans_cap_each_page_and_request_only_the_remaining_count(self):
        first = [{"ticker": "TEST-" + str(index)} for index in range(1000)]
        second = [{"ticker": "TEST-1000"}, {"ticker": "TEST-1001"}]
        self.client.session.get = Mock(side_effect=[
            response(data={"markets": first, "cursor": "page-two"}),
            response(data={"markets": second, "cursor": ""}),
        ])
        result = self.client.get_active_markets(series_ticker="TEST", limit=1002)
        calls = self.client.session.get.call_args_list
        self.assertEqual(len(result), 1002)
        self.assertEqual(calls[0].kwargs["params"], {"status": "open", "series_ticker": "TEST", "limit": 1000})
        self.assertEqual(calls[1].kwargs["params"]["limit"], 2)
        self.assertEqual(calls[1].kwargs["params"]["cursor"], "page-two")

    def test_pagination_deduplicates_exact_tickers(self):
        self.client.session.get = Mock(side_effect=[
            response(data={"markets": [{"ticker": "TEST-A"}], "cursor": "next"}),
            response(data={"markets": [{"ticker": "TEST-A"}, {"ticker": "TEST-B"}], "cursor": ""}),
        ])
        self.assertEqual([row["ticker"] for row in self.client.get_active_markets(limit=2)], ["TEST-A", "TEST-B"])

    def test_pagination_detects_stalled_or_empty_continuation_pages(self):
        for second in [
            {"markets": [{"ticker": "TEST-B"}], "cursor": "next"},
            {"markets": [{"ticker": "TEST-A"}], "cursor": "changed"},
            {"markets": [], "cursor": "changed"},
        ]:
            with self.subTest(second=second):
                self.client.session.get = Mock(side_effect=[
                    response(data={"markets": [{"ticker": "TEST-A"}], "cursor": "next"}),
                    response(data=second),
                ])
                with self.assertRaisesRegex(ValueError, "did not advance"):
                    self.client.get_active_markets(limit=3)
                self.assertEqual(self.client.session.get.call_count, 2)

    def test_market_scan_has_a_page_budget(self):
        self.client.MAX_PAGES = 2
        self.client.session.get = Mock(side_effect=[
            response(data={"markets": [{"ticker": "TEST-A"}], "cursor": "page-two"}),
            response(data={"markets": [{"ticker": "TEST-B"}], "cursor": "page-three"}),
        ])
        with self.assertRaisesRegex(ValueError, "page limit"):
            self.client.get_active_markets(limit=3)

    def test_parameter_validation_precedes_any_request(self):
        self.client.session.get = Mock()
        for invalid in [0, -1, 1.5, True, None]:
            with self.subTest(limit=invalid), self.assertRaises(ValueError):
                self.client.get_active_markets(limit=invalid)
        with self.assertRaises(ValueError):
            self.client.get_active_markets(status="unknown")
        with self.assertRaises(ValueError):
            self.client.get_orderbook("TEST/A")
        with self.assertRaises(ValueError):
            self.client.get_market_trades("TEST-A", limit=1001)
        self.client.session.get.assert_not_called()

    def test_fixed_point_books_keep_subcent_prices_and_fractional_quantities(self):
        self.client.session.get = Mock(return_value=response(data={
            "orderbook_fp": {
                "yes_dollars": [["0.4225", "1.25"], ["0.4100", "30.00"]],
                "no_dollars": [["0.5650", "7.50"]],
            }
        }))
        book = self.client.get_orderbook("TEST-A")
        self.assertEqual(book, {"yes": [[41.0, 30.0], [42.25, 1.25]], "no": [[56.5, 7.5]]})

    def test_legacy_and_empty_books_remain_supported(self):
        for raw, expected in [
            ({"orderbook": {"yes": [[42, 10]], "no": [[56, 20]]}}, {"yes": [[42.0, 10.0]], "no": [[56.0, 20.0]]}),
            ({"orderbook_fp": {"yes_dollars": [], "no_dollars": []}}, {"yes": [], "no": []}),
        ]:
            self.client.session.get = Mock(return_value=response(data=raw))
            self.assertEqual(self.client.get_orderbook("TEST-A"), expected)

    def test_malformed_books_are_never_converted_to_empty_liquidity(self):
        for raw in [
            {},
            {"orderbook_fp": None},
            {"orderbook_fp": {"yes_dollars": None, "no_dollars": []}},
            {"orderbook_fp": {"yes_dollars": [["nan", "1"]], "no_dollars": []}},
            {"orderbook_fp": {"yes_dollars": [["0.5", "0"]], "no_dollars": []}},
            {"orderbook_fp": {"yes_dollars": [[None, "1"]], "no_dollars": []}},
            {"orderbook_fp": {"yes_dollars": [["1.1", "1"]], "no_dollars": []}},
        ]:
            with self.subTest(raw=raw):
                self.client.session.get = Mock(return_value=response(data=raw))
                with self.assertRaises(ValueError):
                    self.client.get_orderbook("TEST-A")

    def test_trades_and_series_validate_public_response_shapes(self):
        self.client.session.get = Mock(return_value=response(data={"trades": [{"ticker": "TEST-A", "count_fp": "1.25"}]}))
        self.assertEqual(self.client.get_market_trades("TEST-A")[0]["count_fp"], "1.25")
        self.client.session.get = Mock(return_value=response(data={"trades": None}))
        with self.assertRaises(ValueError):
            self.client.get_market_trades("TEST-A")
        self.client.session.get = Mock(return_value=response(data={"series": {"ticker": "TEST", "category": "Economics"}}))
        self.assertEqual(self.client.get_series("TEST")["category"], "Economics")
        self.client.session.get = Mock(return_value=response(data={"series": {"ticker": "OTHER"}}))
        with self.assertRaisesRegex(ValueError, "mismatched series"):
            self.client.get_series("TEST")


if __name__ == "__main__":
    unittest.main()
