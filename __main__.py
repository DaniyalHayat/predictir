import argparse
import logging

import requests

from .pipeline import EquityResearchPipeline


def main():
    parser = argparse.ArgumentParser(
        description="Predictir prediction market and gaming/lodging equity research pipeline"
    )
    parser.add_argument(
        "--live",
        action="store_true",
        help="Read public Kalshi markets; the default mode uses labeled synthetic examples"
    )
    parser.add_argument(
        "--series",
        action="append",
        default=[],
        help="Filter live data by series ticker; repeat for multiple series",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=50,
        help="Maximum markets per selected series, or overall without series filters",
    )
    parser.add_argument(
        "--output-dir",
        type=str,
        default="outputs",
        help="Directory for CSV and Excel research exhibits"
    )
    args = parser.parse_args()
    if args.limit < 1:
        parser.error("--limit must be a positive integer")
    if args.series and not args.live:
        parser.error("--series requires --live")

    logging.basicConfig(level=logging.INFO, format="[%(levelname)s] %(message)s")
    try:
        pipeline = EquityResearchPipeline(output_dir=args.output_dir, use_live_api=args.live,
                                          series_tickers=args.series, limit=args.limit)
        artifacts = pipeline.run()
    except (requests.RequestException, ValueError, OSError) as error:
        parser.exit(1, f"Export failed. {error}\n")

    print("Live market export" if args.live else "Synthetic example export")
    print(artifacts["csv_path"])
    print(artifacts["excel_path"])


if __name__ == "__main__":
    main()
