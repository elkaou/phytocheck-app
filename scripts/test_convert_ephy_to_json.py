"""Tests de régression pour les métadonnées mises à jour par la conversion E-Phy."""

import tempfile
import unittest
import json
import csv
from pathlib import Path

from scripts import convert_ephy_to_json as converter


class UpdateTermsDatabaseDateTests(unittest.TestCase):
    def test_updates_the_database_date_in_markdown_and_html_terms(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            markdown_terms = root / "TERMS_OF_SERVICE.md"
            html_terms = root / "terms-of-service.html"

            markdown_terms.write_text(
                "**Date actuelle de la base** : 21/01/2026\n",
                encoding="utf-8",
            )
            html_terms.write_text(
                "<p><strong>Date actuelle de la base</strong> : 15/04/2026</p>\n",
                encoding="utf-8",
            )

            original_markdown_terms = converter.TERMS_OF_SERVICE
            original_html_terms = converter.TERMS_OF_SERVICE_HTML
            try:
                converter.TERMS_OF_SERVICE = markdown_terms
                converter.TERMS_OF_SERVICE_HTML = html_terms

                converter.update_terms_database_date("30/08/2026")
            finally:
                converter.TERMS_OF_SERVICE = original_markdown_terms
                converter.TERMS_OF_SERVICE_HTML = original_html_terms

            self.assertIn("**Date actuelle de la base** : 30/08/2026", markdown_terms.read_text(encoding="utf-8"))
            self.assertIn("<strong>Date actuelle de la base</strong> : 30/08/2026</p>", html_terms.read_text(encoding="utf-8"))


class UpdateManifestTests(unittest.TestCase):
    def test_preserves_article_53_metadata_when_ephy_is_refreshed(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            local_manifest = root / "assets" / "data" / "manifest.json"
            local_manifest.parent.mkdir(parents=True)
            remote_manifest = root / "phytocheck-data" / "manifest.json"
            remote_manifest.parent.mkdir(parents=True)
            emergency = {
                "updated_at": "2026-10-02T11:49:03Z",
                "count": 60,
                "active_source_count": 60,
            }
            local_manifest.write_text(
                json.dumps({"version": "1.0", "emergency_authorizations": emergency}),
                encoding="utf-8",
            )
            remote_manifest.write_text(
                json.dumps({"version": "1.0", "emergency_authorizations": emergency}),
                encoding="utf-8",
            )

            original_root = converter.PROJECT_ROOT
            original_search_paths = converter.MANIFEST_SEARCH_PATHS
            try:
                converter.PROJECT_ROOT = root
                converter.MANIFEST_SEARCH_PATHS = [remote_manifest]
                converter.update_manifest("02/10/2026", 17218, 2540, 18556)
            finally:
                converter.PROJECT_ROOT = original_root
                converter.MANIFEST_SEARCH_PATHS = original_search_paths

            for manifest_path in (local_manifest, remote_manifest):
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
                self.assertEqual(manifest["updated_at"], "02/10/2026")
                self.assertEqual(manifest["products_count"], 17218)
                self.assertEqual(manifest["risks_count"], 2540)
                self.assertEqual(manifest["usages_count"], 18556)
                self.assertEqual(manifest["emergency_authorizations"], emergency)

    def test_keeps_the_most_recent_article_53_metadata(self):
        older = {"updated_at": "2026-11-30T16:53:40Z", "count": 72}
        newer = {"updated_at": "2026-12-23T12:17:14Z", "count": 76}
        for local, remote in ((older, newer), (newer, older)):
            with self.subTest(local=local), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                local_manifest = root / "assets/data/manifest.json"
                local_manifest.parent.mkdir(parents=True)
                remote_manifest = root / "remote-manifest.json"
                local_manifest.write_text(json.dumps({"emergency_authorizations": local}), encoding="utf-8")
                # Certains exports Windows ajoutent un BOM UTF-8.
                remote_manifest.write_text(json.dumps({"emergency_authorizations": remote}), encoding="utf-8-sig")
                previous_root, previous_paths = converter.PROJECT_ROOT, converter.MANIFEST_SEARCH_PATHS
                try:
                    converter.PROJECT_ROOT, converter.MANIFEST_SEARCH_PATHS = root, [remote_manifest]
                    converter.update_manifest("28/12/2026", 0, 0, 0)
                finally:
                    converter.PROJECT_ROOT, converter.MANIFEST_SEARCH_PATHS = previous_root, previous_paths
                for path in (local_manifest, remote_manifest):
                    manifest = json.loads(path.read_text(encoding="utf-8"))
                    self.assertEqual(manifest["emergency_authorizations"], newer)

    def test_preserves_line_supplements_and_hashes_in_local_and_remote_manifest(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            data = root / "assets/data"
            data.mkdir(parents=True)
            supplements = [{"amm": "123", "match": {"usage": "Vigne", "dar": "28"}, "source_url": "https://ephy.anses.fr/ppp/test", "fields": {}}]
            (data / "manifest.json").write_text(json.dumps({"usage_supplements": supplements}))
            for filename in ("products.json", "risk-phrases.json", "usages.json"):
                (data / filename).write_text("[]")
            remote = root / "remote-manifest.json"
            remote.write_text("{}")
            previous_root, previous_paths = converter.PROJECT_ROOT, converter.MANIFEST_SEARCH_PATHS
            try:
                converter.PROJECT_ROOT, converter.MANIFEST_SEARCH_PATHS = root, [remote]
                converter.update_manifest("15/04/2026", 0, 0, 0)
            finally:
                converter.PROJECT_ROOT, converter.MANIFEST_SEARCH_PATHS = previous_root, previous_paths
            for path in (data / "manifest.json", remote):
                manifest = json.loads(path.read_text())
                self.assertEqual(manifest["usage_supplements"], supplements)
                self.assertEqual(manifest["schema_version"], 2)
                self.assertEqual(len(manifest["content_hashes"]), 3)
                self.assertIn("source_file", manifest["usage_regulatory_dates"])


class UpdateDataBatchTests(unittest.TestCase):
    def test_uses_a_single_line_python_zip_extraction_command_for_cmd(self):
        batch_file = converter.PROJECT_ROOT / "update_data.bat"
        content = batch_file.read_text(encoding="utf-8")

        self.assertIn(
            "python -c \"import zipfile; z=zipfile.ZipFile(r'%ZIP_FILE%'); z.extract('produits_utf8.csv', '.'); z.extract('produits_phrases_de_risque_utf8.csv', '.'); z.close()\"",
            content,
        )
        self.assertNotIn("import zipfile, sys\n", content)

    def test_uses_github_remote_only_when_it_targets_the_official_repository(self):
        batch_file = converter.PROJECT_ROOT / "update_data.bat"
        content = batch_file.read_text(encoding="utf-8")

        self.assertIn("set APP_REMOTE=origin", content)
        self.assertIn("git remote get-url github", content)
        self.assertIn("github.com/elkaou/phytocheck-app", content)
        self.assertIn("if not errorlevel 1 set APP_REMOTE=github", content)

    def test_windows_uses_source_archive_date_not_execution_date(self):
        content = (converter.PROJECT_ROOT / "scripts/update-ephy.ps1").read_text(encoding="utf-8")
        self.assertIn('"--source-date", $sourceDateIso', content)
        self.assertIn('$usageEntry.LastWriteTime.ToString("yyyy-MM-dd")', content)
        self.assertIn('$remoteManifest.dataset_revision -ne $localManifest.dataset_revision', content)


class UsageRegulatoryTests(unittest.TestCase):
    def convert_rows(self, rows, supplements=None):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "usages.csv"
            headers = list(dict.fromkeys(key for row in rows for key in row))
            with path.open("w", encoding="utf-8-sig", newline="") as stream:
                writer = csv.DictWriter(stream, fieldnames=headers, delimiter=";")
                writer.writeheader()
                writer.writerows(rows)
            return converter.convert_usages(path, supplements=[] if supplements is None else supplements)

    def row(self, **values):
        return {"numero AMM": "123", "identifiant usage": "Vigne*Trt Part.Aer.*Mildiou(s)",
                "etat usage": "Retrait", " date decision": "31/10/2025",
                "date fin distribution": "30/04/2026", "date fin utilisation": "30/04/2027", **values}

    def test_date_normalization_is_strict(self):
        self.assertEqual(converter.parse_regulatory_date(" 10/12/2025 "), "2025-12-10")
        self.assertEqual(converter.parse_regulatory_date("2024-02-29"), "2024-02-29")
        for raw in (None, "", "31/02/2026", "2026-02-30", "2026-1-1", "tomorrow", "01/01/1800"):
            self.assertIsNone(converter.parse_regulatory_date(raw))

    def test_csv_dates_and_text_identifier_are_preserved_but_decision_not_guessed(self):
        entry = self.convert_rows([self.row()])["123"][0]
        self.assertEqual(entry["date_decision"], "2025-10-31")
        self.assertEqual(entry["date_fin_distribution"], "2026-04-30")
        self.assertEqual(entry["date_fin_utilisation"], "2027-04-30")
        self.assertTrue(entry["regulatory_dates_known"])
        self.assertNotIn("date_retrait_usage", entry)
        self.assertNotIn("usage_id", entry)
        self.assertNotIn("source_decision", entry)
        self.assertEqual(entry["usage"], "Vigne*Trt Part.Aer.*Mildiou(s)")

    def test_invalid_date_is_unknown_not_explicit_no_grace(self):
        entry = self.convert_rows([self.row(**{"date fin utilisation": "30/02/2027"})])["123"][0]
        self.assertFalse(entry["regulatory_dates_known"])
        self.assertNotIn("date_fin_utilisation", entry)
        empty = self.convert_rows([self.row(**{"date fin utilisation": "", "date fin distribution": ""})])["123"][0]
        self.assertTrue(empty["regulatory_dates_known"])

    def test_legacy_csv_without_date_headers_is_unknown(self):
        entry = self.convert_rows([{"numero AMM": "123", "identifiant usage": "Vigne*Traitement", "etat usage": "Retrait"}])["123"][0]
        self.assertFalse(entry["regulatory_dates_known"])

    def test_dar_bbch_and_all_conditions_remain_distinct_and_stable(self):
        rows = [self.row(**{"delai avant recolte bbch": "69", "condition emploi": "avant floraison", "tade cultural max (BBCH)": "69", "ZNT plantes non cibles (en m)": "5"}),
                self.row(**{"delai avant recolte jour": "28", "condition emploi": "après floraison"})]
        entries = self.convert_rows(rows)["123"]
        self.assertEqual(len(entries), 2)
        self.assertEqual(entries[0]["dar_bbch"], "69")
        self.assertEqual(entries[0]["stade_cultural_max_bbch"], "69")
        self.assertEqual(entries[0]["znt_plantes"], "5")
        self.assertEqual(entries[1]["dar"], "28")
        self.assertNotEqual(entries[0]["usage_key"], entries[1]["usage_key"])
        self.assertEqual({entry["usage_key"] for entry in entries}, {entry["usage_key"] for entry in self.convert_rows(list(reversed(rows)))["123"]})
        identical = self.convert_rows([rows[0], rows[0]])["123"]
        self.assertEqual(len(identical), 2)
        self.assertNotEqual(identical[0]["usage_key"], identical[1]["usage_key"])

    def test_code_usage_is_only_a_real_numeric_source_code(self):
        good = self.convert_rows([self.row(**{"code usage": "12703203"})])["123"][0]
        self.assertEqual(good["usage_id"], "12703203")
        bad = self.convert_rows([self.row(**{"code usage": "vigne"})])["123"][0]
        self.assertNotIn("usage_id", bad)

    def test_supplement_is_source_scoped_to_usage_condition_and_decision(self):
        supplements = [{"amm": "123", "match": {"usage": "Vigne*Trt Part.Aer.*Mildiou(s)", "dar": "", "date_decision": "2025-10-31"},
                        "fields": {"usage_id": "12703203", "dar_bbch": "69", "date_retrait_usage": "2025-10-31"}, "source_url": "https://ephy.anses.fr/ppp/fosfocymstar"}]
        rows = [self.row(), self.row(**{"delai avant recolte jour": "28"}), self.row(**{" date decision": "01/11/2025"})]
        entries = self.convert_rows(rows, supplements)["123"]
        self.assertEqual(entries[0]["dar_bbch"], "69")
        self.assertEqual(entries[0]["date_retrait_usage"], "2025-10-31")
        self.assertNotIn("dar_bbch", entries[1])
        self.assertNotIn("date_retrait_usage", entries[2])
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "manifest.json"
            path.write_text(json.dumps({"usage_supplements": supplements}))
            self.assertEqual(converter.load_usage_supplements(path), supplements)

    def test_inconsistent_dates_remain_present_but_unknown(self):
        entry = self.convert_rows([self.row(**{"date fin distribution": "30/04/2028"})])["123"][0]
        self.assertEqual(entry["date_fin_distribution"], "2028-04-30")
        self.assertFalse(entry["regulatory_dates_known"])

    def test_revision_changes_with_content_not_counts_or_date(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name in ("products.json", "risk-phrases.json", "usages.json"):
                (root / name).write_text("[]")
            first = converter.dataset_metadata(root)
            (root / "usages.json").write_text('[{"dar":"28"}]')
            second = converter.dataset_metadata(root)
            self.assertEqual(first["schema_version"], 2)
            self.assertNotEqual(first["dataset_revision"], second["dataset_revision"])
            self.assertNotEqual(first["content_hashes"]["usages.json"], second["content_hashes"]["usages.json"])


if __name__ == "__main__":
    unittest.main()
