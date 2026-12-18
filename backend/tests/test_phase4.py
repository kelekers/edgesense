"""Tests for Phase 4 benchmark export endpoint (Markdown, CSV, JSON)."""

from __future__ import annotations

import csv
import io

from fastapi.testclient import TestClient

from backend.app.api.main import app


def test_bench_export_markdown_csv_json() -> None:
    with TestClient(app) as client:
        results_resp = client.get("/api/bench/results")
        assert results_resp.status_code == 200
        expected_runs = results_resp.json()["latest_report"]["runs"]
        assert len(expected_runs) >= 1

        # Markdown export
        md_resp = client.get("/api/bench/export?format=md")
        assert md_resp.status_code == 200
        assert "text/markdown" in md_resp.headers["content-type"]
        assert "edgesense_benchmark_report.md" in md_resp.headers["content-disposition"]
        assert "EdgeSense-Bench" in md_resp.text
        assert "empirical_local" in md_resp.text
        assert "| Streams |" in md_resp.text

        # CSV export
        csv_resp = client.get("/api/bench/export?format=csv")
        assert csv_resp.status_code == 200
        assert "text/csv" in csv_resp.headers["content-type"]
        assert "edgesense_benchmark_report.csv" in csv_resp.headers["content-disposition"]
        rows = list(csv.DictReader(io.StringIO(csv_resp.text)))
        assert len(rows) == len(expected_runs)
        assert rows[0]["measurement_source"] == "empirical_local"

        # JSON export
        json_resp = client.get("/api/bench/export?format=json")
        assert json_resp.status_code == 200
        assert "application/json" in json_resp.headers["content-type"]
        assert "edgesense_benchmark_report.json" in json_resp.headers["content-disposition"]
        exported = json_resp.json()
        assert exported["measurement_source"] == "empirical_local"
        assert len(exported["runs"]) == len(expected_runs)

        # Invalid format rejected cleanly
        bad_resp = client.get("/api/bench/export?format=xml")
        assert bad_resp.status_code == 422
