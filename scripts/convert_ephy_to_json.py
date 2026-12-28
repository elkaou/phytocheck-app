#!/usr/bin/env python3
"""
convert_ephy_to_json.py
=======================
Convertit les fichiers CSV E-PHY en JSON pour l'application PhytoCheck.
Intègre également les produits PCP (Permis de Commerce Parallèle) si le CSV est présent.

Usage :
    python scripts/convert_ephy_to_json.py [--products CSV] [--risks CSV] [--pcp CSV]
        [--conditions CSV] [--out-dir DIR]
    python scripts/convert_ephy_to_json.py --bee-only [--conditions CSV] [--out-dir DIR]

Fichiers CSV attendus (téléchargeables sur https://ephy.anses.fr) :
    - Produits phytopharmaceutiques : "produits_utf8.csv"
    - Phrases de risque :             "produits_phrases_de_risque_utf8.csv"
    - Permis de commerce parallèle :  "permis_de_commerce_parallele_utf8.csv" (optionnel)
    - Usages des produits autorisés : "usages_des_produits_autorises_utf8.csv" (optionnel)
    - Conditions d'emploi : "produits_condition_emploi_utf8.csv" (optionnel)

Sorties générées dans assets/data/ :
    - products.json
    - risk-phrases.json
    - usages.json (si le CSV usages est présent)
    - bee-restrictions.json (si le CSV des conditions d'emploi est présent)

Le script met également à jour automatiquement :
    - DB_UPDATE_DATE dans lib/product-service.ts
    - BUNDLE_MANIFEST dans lib/data-context.tsx
    - manifest.json dans le dépôt phytocheck-data (GitHub Pages)
    - la date de la base E-Phy dans les CGU Markdown et HTML
"""

import csv
import json
import os
import sys
import re
import argparse
import hashlib
from datetime import date
from pathlib import Path

# ── Chemins par défaut (relatifs à la racine du projet) ──────────────────────
SCRIPT_DIR = Path(__file__).parent
PROJECT_ROOT = SCRIPT_DIR.parent
DEFAULT_PRODUCTS_CSV = PROJECT_ROOT / "produits_utf8.csv"
DEFAULT_RISKS_CSV = PROJECT_ROOT / "produits_phrases_de_risque_utf8.csv"
DEFAULT_PCP_CSV = PROJECT_ROOT / "permis_de_commerce_parallele_utf8.csv"
# Le fichier détaillé contient l'identifiant usage, l'état, la dose et les
# cultures. Le fichier usages_des_produits_autorises_utf8.csv décrit les
# produits autorisés mais ne contient pas ces lignes d'usages détaillées.
DEFAULT_USAGES_CSV = PROJECT_ROOT / "produits_usages_utf8.csv"
DEFAULT_CONDITIONS_CSV = PROJECT_ROOT / "produits_condition_emploi_utf8.csv"
OUT_DIR = PROJECT_ROOT / "assets" / "data"
PRODUCT_SERVICE = PROJECT_ROOT / "lib" / "product-service.ts"
TERMS_OF_SERVICE = PROJECT_ROOT / "TERMS_OF_SERVICE.md"
TERMS_OF_SERVICE_HTML = PROJECT_ROOT / "docs" / "terms-of-service.html"

# Chemins possibles pour le dépôt phytocheck-data (manifest GitHub Pages)
# Le script cherche automatiquement dans les emplacements courants
MANIFEST_SEARCH_PATHS = [
    PROJECT_ROOT.parent / "phytocheck-data" / "manifest.json",  # dossier frère
    Path.home() / "phytocheck-data" / "manifest.json",           # home
    Path("C:/phytocheck-data/manifest.json"),                     # Windows absolu
    Path("D:/phytocheck-data/manifest.json"),                     # Windows D:
]

# Chemin vers data-context.tsx (pour mettre à jour BUNDLE_MANIFEST)
DATA_CONTEXT = PROJECT_ROOT / "lib" / "data-context.tsx"

# ── Colonnes du CSV produits (produits_utf8.csv) ─────────────────────────────
# Séparateur : point-virgule
COL_AMM          = "numero AMM"
COL_NOM          = "nom produit"
COL_NOMS_SEC     = "seconds noms commerciaux"
COL_TITULAIRE    = "titulaire"
COL_GAMME        = "gamme usage"
COL_SUBSTANCES   = "Substances actives"
COL_FONCTIONS    = "fonctions"
COL_FORMULATION  = "formulations"
COL_ETAT         = "Etat d\u2019autorisation"  # apostrophe typographique (U+2019)
# Variantes observées dans les CSV E-Phy selon l'encodage :
COL_ETAT_VARIANTS = [
    "Etat d\u2019autorisation",   # apostrophe typographique correcte
    "Etat d'autorisation",     # apostrophe ASCII simple
    "Etat d\u00e2\u20ac\u2122autorisation",  # UTF-8 mal interprété (â€™)
    "Etat dautorisation",      # sans apostrophe
]
COL_DATE_RETRAIT = "Date de retrait du produit"
COL_DATE_AUTH    = "Date de première autorisation"

# ── Colonnes du CSV risques (produits_phrases_de_risque_utf8.csv) ────────────
# Séparateur : point-virgule
COL_AMM_RISK     = "numero AMM"
COL_PHRASE_CODE  = "Libellé court phrase de risque "   # espace intentionnel (nom réel dans CSV)
COL_PHRASE_LIB   = "Libellé long phrase de risque"


def parse_args():
    parser = argparse.ArgumentParser(description="Convertit les CSV E-PHY en JSON pour PhytoCheck")
    parser.add_argument("--products", default=str(DEFAULT_PRODUCTS_CSV),
                        help=f"Chemin vers le CSV produits (défaut: {DEFAULT_PRODUCTS_CSV.name})")
    parser.add_argument("--risks", default=str(DEFAULT_RISKS_CSV),
                        help=f"Chemin vers le CSV risques (défaut: {DEFAULT_RISKS_CSV.name})")
    parser.add_argument("--pcp", default=str(DEFAULT_PCP_CSV),
                        help=f"Chemin vers le CSV PCP (défaut: {DEFAULT_PCP_CSV.name})")
    parser.add_argument("--out-dir", default=str(OUT_DIR),
                        help=f"Dossier de sortie des JSON (défaut: {OUT_DIR})")
    parser.add_argument("--no-update-ts", action="store_true",
                        help="Ne pas mettre à jour product-service.ts automatiquement")
    parser.add_argument("--no-pcp", action="store_true",
                        help="Ne pas intégrer les produits PCP même si le CSV est présent")
    parser.add_argument("--usages", default=str(DEFAULT_USAGES_CSV),
                        help=f"Chemin vers le CSV usages (défaut: {DEFAULT_USAGES_CSV.name})")
    parser.add_argument("--no-usages", action="store_true",
                        help="Ne pas générer usages.json même si le CSV est présent")
    parser.add_argument("--conditions", default=str(DEFAULT_CONDITIONS_CSV),
                        help=f"Chemin vers le CSV des conditions d'emploi (défaut: {DEFAULT_CONDITIONS_CSV.name})")
    parser.add_argument("--no-bee", action="store_true",
                        help="Ne pas générer bee-restrictions.json")
    parser.add_argument("--bee-only", action="store_true",
                        help="Générer uniquement bee-restrictions.json ; les CSV produits/risques ne sont pas requis")
    parser.add_argument("--source-date", help="Date de l’export officiel YYYY-MM-DD ; sinon conserver la date du manifeste existant")
    return parser.parse_args()


def open_csv(filepath):
    """Ouvre un CSV E-PHY avec encodage UTF-8 et séparateur point-virgule."""
    return open(filepath, encoding="utf-8-sig", newline="")


def normalize_row(row):
    """Normalise les clés d'une ligne CSV (strip espaces/BOM)."""
    return {k.strip().lstrip("\ufeff"): (v.strip() if v else "") for k, v in row.items()}


def find_col(row, *candidates):
    """Cherche la première clé candidate présente dans la ligne (insensible à la casse et aux espaces)."""
    row_lower = {k.strip().lower(): k for k in row.keys()}
    for c in candidates:
        key = row_lower.get(c.strip().lower())
        if key is not None:
            return row.get(key, "")
    return ""


def get_etat(row):
    """Récupère la valeur de la colonne état en testant toutes les variantes connues du nom."""
    for variant in COL_ETAT_VARIANTS:
        val = row.get(variant, None)
        if val is not None:
            return val.strip()
    # Recherche insensible à la casse en dernier recours
    for key in row.keys():
        normalized = key.strip().lower().replace("\u2019", "'").replace("\u00e2\u20ac\u2122", "'")
        if "etat" in normalized and "autorisation" in normalized:
            return row[key].strip()
    return ""


def find_pcp_etat_column(fieldnames):
    """Trouver la colonne d'état d'autorisation dans le CSV PCP."""
    for col in fieldnames:
        if "tat" in col.lower() and "autor" in col.lower():
            return col
    return None


def convert_products(csv_path):
    """Lit le CSV produits E-PHY et retourne une liste de dicts."""
    print(f"  Fichier : {csv_path}")
    products = []

    with open_csv(csv_path) as f:
        reader = csv.DictReader(f, delimiter=";")
        headers = reader.fieldnames or []
        print(f"  Colonnes détectées : {[h.strip() for h in headers[:8]]}...")

        for row in reader:
            row = normalize_row(row)

            amm = row.get(COL_AMM, "").strip()
            if not amm:
                continue

            # Normaliser l'état : "RETIRE" ou "AUTORISE"
            etat = get_etat(row).upper()
            if "RETIR" in etat:
                etat = "RETIRE"
            elif etat:
                etat = "AUTORISE"

            products.append({
                "amm": amm,
                "nom": row.get(COL_NOM, ""),
                "nomsSecondaires": row.get(COL_NOMS_SEC, ""),
                "titulaire": row.get(COL_TITULAIRE, ""),
                "gammeUsage": row.get(COL_GAMME, ""),
                "substancesActives": row.get(COL_SUBSTANCES, ""),
                "fonctions": row.get(COL_FONCTIONS, ""),
                "formulation": row.get(COL_FORMULATION, ""),
                "etat": etat,
                "dateRetrait": row.get(COL_DATE_RETRAIT, ""),
                "dateAutorisation": row.get(COL_DATE_AUTH, ""),
            })

    return products


def convert_pcp(csv_path, ephy_products):
    """
    Lit le CSV PCP (Permis de Commerce Parallèle) et retourne une liste de dicts.
    Les infos (substances, fonctions, formulation) sont récupérées depuis le produit
    de référence français dans ephy_products.
    """
    print(f"  Fichier : {csv_path}")

    # Index des produits E-Phy par AMM
    amm_index = {p["amm"]: p for p in ephy_products}
    existing_amms = set(amm_index.keys())

    # Lire et regrouper par N° Permis (un produit PCP peut avoir plusieurs lignes)
    pcp_by_permis = {}
    total_rows = 0

    with open(csv_path, encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f, delimiter=";")
        etat_col = find_pcp_etat_column(reader.fieldnames or [])
        if not etat_col:
            print("  ERREUR: Colonne 'Etat d'autorisation' non trouvée dans le CSV PCP !")
            return []

        for row in reader:
            total_rows += 1
            permis = row.get("N° Permis", "").strip()
            if not permis:
                continue

            if permis not in pcp_by_permis:
                pcp_by_permis[permis] = {
                    "nom": row.get("Nom du produit", "").strip(),
                    "permis": permis,
                    "etat": row.get(etat_col, "").strip(),
                    "titulaire": row.get("Détenteur PCP", "").strip(),
                    "ref_nom": row.get("Produit de référence français", "").strip(),
                    "ref_amm": row.get("N° AMM de référence français", "").strip(),
                    "noms_importes": set(),
                }

            nom_importe = row.get("Nom du produit importé", "").strip()
            if nom_importe:
                pcp_by_permis[permis]["noms_importes"].add(nom_importe)

    print(f"  {total_rows} lignes CSV, {len(pcp_by_permis)} produits PCP uniques")

    # Construire les produits PCP
    pcp_products = []
    with_ref = 0
    no_ref = 0
    skipped = 0

    for permis, entry in pcp_by_permis.items():
        # Ne pas ajouter si le permis existe déjà comme AMM dans E-Phy
        if permis in existing_amms:
            skipped += 1
            continue

        # Chercher le produit de référence
        ref_amm = entry.get("ref_amm", "")
        ref_product = amm_index.get(ref_amm)

        if ref_product:
            with_ref += 1
            substances = ref_product.get("substancesActives", "")
            fonctions = ref_product.get("fonctions", "")
            formulation = ref_product.get("formulation", "")
            date_autorisation = ref_product.get("dateAutorisation", "")
        else:
            no_ref += 1
            substances = ""
            fonctions = ""
            formulation = ""
            date_autorisation = ""

        # Construire les noms secondaires
        # On inclut :
        # 1. Le produit de référence français (ex: AKA pour TOPMAX)
        # 2. Les noms des produits importés (ex: TREVISTAR) pour qu'ils soient trouvables à la recherche
        noms_secondaires_parts = []
        ref_nom = entry.get("ref_nom", "")
        if ref_nom and ref_nom.upper() != entry["nom"].upper():
            noms_secondaires_parts.append(ref_nom)
        # Ajouter les noms importés étrangers pour permettre la recherche par nom étranger
        for nom_importe in sorted(entry.get("noms_importes", set())):
            if nom_importe.upper() != entry["nom"].upper() and nom_importe not in noms_secondaires_parts:
                noms_secondaires_parts.append(nom_importe)
        noms_secondaires = " | ".join(noms_secondaires_parts)

        # Normaliser l'état
        etat = entry["etat"].upper()
        if "RETIR" in etat:
            etat = "RETIRE"
        elif etat:
            etat = "AUTORISE"

        pcp_products.append({
            "amm": permis,
            "referenceAmm": ref_amm,
            "nom": entry["nom"],
            "nomsSecondaires": noms_secondaires,
            "titulaire": entry["titulaire"],
            "gammeUsage": "Professionnel",
            "substancesActives": substances,
            "fonctions": fonctions,
            "formulation": formulation,
            "etat": etat,
            "dateRetrait": "",
            "dateAutorisation": date_autorisation,
        })

    print(f"  → {len(pcp_products)} produits PCP ajoutés (ref trouvée: {with_ref}, sans ref: {no_ref}, ignorés: {skipped})")
    return pcp_products


def convert_risks(csv_path):
    """Lit le CSV phrases de risque E-PHY et retourne un dict {amm: [{code, libelle}]}."""
    print(f"  Fichier : {csv_path}")
    risk_map = {}

    with open_csv(csv_path) as f:
        reader = csv.DictReader(f, delimiter=";")
        headers = reader.fieldnames or []
        print(f"  Colonnes détectées : {[h.strip() for h in headers]}...")

        for row in reader:
            row = normalize_row(row)

            amm = row.get(COL_AMM_RISK, "").strip()
            # Le nom de colonne du code peut avoir un espace trailing dans le CSV réel
            code = row.get(COL_PHRASE_CODE, row.get(COL_PHRASE_CODE.strip(), "")).strip()
            libelle = row.get(COL_PHRASE_LIB, "").strip()

            if not amm or not code:
                continue

            if amm not in risk_map:
                risk_map[amm] = []

            entry = {"code": code, "libelle": libelle}
            if entry not in risk_map[amm]:
                risk_map[amm].append(entry)

    return risk_map


SCHEMA_VERSION = 2
EPHY_EXPORT_URL = "https://www.data.gouv.fr/api/1/datasets/r/cb51408e-2b97-43a4-94e2-c0de5c3bf5b2"
REGULATORY_FIELDS = ("date_decision", "date_retrait_usage", "date_fin_distribution", "date_fin_utilisation")


def parse_regulatory_date(value):
    """ISO strict en sortie ; absence/date impossible => None, jamais un délai implicite."""
    raw = (value or "").strip()
    match = re.fullmatch(r"(\d{2})/(\d{2})/(\d{4})", raw)
    if match:
        raw = f"{match[3]}-{match[2]}-{match[1]}"
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw):
        return None
    try:
        parsed = date.fromisoformat(raw)
        return parsed.isoformat() if parsed.year >= 1900 else None
    except ValueError:
        return None


def usage_line_key(amm, entry):
    """Identité de conditions, pas identité du seul libellé/DAR fusionné."""
    excluded = {*REGULATORY_FIELDS, "usage_id", "usage_key", "regulatory_dates_known", "source_url", "source_decision"}
    conditions = {k: v for k, v in entry.items() if k not in excluded}
    content = json.dumps([str(amm), conditions], ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return f"{amm}:{hashlib.sha256(content.encode('utf-8')).hexdigest()[:24]}"


def load_usage_supplements(manifest_path=None):
    """Compléments explicites du manifeste : persistants aussi en conversion Windows."""
    path = Path(manifest_path) if manifest_path else PROJECT_ROOT / "assets/data/manifest.json"
    if not path.exists():
        return []
    manifest = json.loads(path.read_text(encoding="utf-8"))
    return manifest.get("usage_supplements", [])


def apply_usage_supplements(amm, entry, supplements):
    for supplement in supplements:
        selector = supplement.get("match", {})
        # Refuser les compléments globaux AMM ou non sourcés. Les conditions
        # et la décision attendue évitent de réutiliser une ancienne décision.
        if supplement.get("amm") != amm or not selector.get("usage") or "dar" not in selector:
            continue
        if not supplement.get("source_url", "").startswith("https://ephy.anses.fr/"):
            continue
        if any(entry.get(key, "") != value for key, value in selector.items()):
            continue
        fields = supplement.get("fields", {})
        for key, value in fields.items():
            if key in REGULATORY_FIELDS:
                parsed = parse_regulatory_date(value)
                if not parsed:
                    raise ValueError(f"Date invalide dans le complément {amm}: {key}")
                entry[key] = parsed
            elif key == "usage_id":
                if not re.fullmatch(r"\d+", str(value)):
                    raise ValueError(f"Code usage non numérique pour {amm}")
                entry[key] = str(value)
            elif key == "dar_bbch":
                entry[key] = str(value)
        entry["source_url"] = supplement["source_url"]
        if supplement.get("source_decision"):
            entry["source_decision"] = supplement["source_decision"]


def convert_usages(csv_path, supplements=None):
    """Lit le CSV usages E-PHY et retourne un dict {amm: [{culture, application, cible, etat, dose, unite, nb_max_appli, condition}]}."""
    print(f"  Fichier : {csv_path}")
    usages_map = {}
    supplements = load_usage_supplements() if supplements is None else supplements

    with open_csv(csv_path) as f:
        reader = csv.DictReader(f, delimiter=";")
        headers = reader.fieldnames or []
        print(f"  Colonnes détectées : {[h.strip() for h in headers[:6]]}...")

        for row in reader:
            row = normalize_row(row)

            amm = row.get("numero AMM", "").strip()
            if not amm:
                continue

            # Extraire les champs de l'identifiant usage (format: "Culture * Mode * Cible")
            identifiant = row.get("identifiant usage", "").strip()
            parts = [p.strip() for p in identifiant.split("*")]
            culture = parts[0] if len(parts) > 0 else ""
            application = parts[1] if len(parts) > 1 else ""
            cible = parts[2] if len(parts) > 2 else ""

            etat = row.get("etat usage", row.get("etat", row.get("Etat", ""))).strip()
            # Conserver aussi les usages retirés. Ils ne sont pas affichés dans
            # « Usages autorisés » et ne servent pas à la recherche par culture,
            # mais restent indispensables aux filtres Stock « Retirés / PPNU »
            # (ex. BORAVI WG sur crucifères oléagineuses).
            dose = row.get("dose retenue", row.get("dose", row.get("Dose", ""))).strip()
            unite = row.get("dose retenue unite", row.get("unite", row.get("Unité", row.get("unite dose", "")))).strip()
            nb_max = row.get("nombre max d'application", row.get("nombre max d'applications", row.get("nb max appli", ""))).strip()
            condition = row.get("condition emploi", row.get("conditions d'emploi", row.get("condition", ""))).strip()
            dar = row.get("delai avant recolte jour", row.get("DAR", row.get("dar", ""))).strip()
            znt = row.get("ZNT aquatique (en m)", row.get("ZNT aquatique", row.get("znt", ""))).strip()

            if not culture:
                continue

            entry = {}
            entry["culture"] = culture
            if application:
                entry["application"] = application
            if cible:
                entry["cible"] = cible
            if etat:
                entry["etat"] = etat
            if dose:
                entry["dose"] = dose
            if unite:
                entry["unite"] = unite
            if nb_max:
                entry["nb_max_appli"] = nb_max
            if dar:
                entry["dar"] = dar
            if znt:
                entry["znt_aqua"] = znt
            if condition:
                entry["condition"] = condition

            entry["usage"] = identifiant
            raw_dates = {
                "date_decision": find_col(row, "date decision", "date décision"),
                "date_retrait_usage": find_col(row, "date retrait usage", "date de retrait de l'usage"),
                "date_fin_distribution": find_col(row, "date fin distribution", "date de fin de distribution"),
                "date_fin_utilisation": find_col(row, "date fin utilisation", "date de fin d'utilisation"),
            }
            dates_headers = {h.strip().lower() for h in headers}
            entry["regulatory_dates_known"] = (
                {"date fin distribution", "date fin utilisation"}.issubset(dates_headers)
                and all(not raw or parse_regulatory_date(raw) for raw in raw_dates.values())
            )
            for key, raw in raw_dates.items():
                parsed = parse_regulatory_date(raw)
                if parsed:
                    entry[key] = parsed
            # date decision n'est pas automatiquement une date de retrait :
            # seul un champ explicite ou un complément vérifié le démontre.
            code = find_col(row, "code usage", "numero usage", "numéro usage", "usage id")
            if re.fullmatch(r"\d+", code):
                entry["usage_id"] = code
            extra_columns = {
                "dar_bbch": ("delai avant recolte bbch", "délai avant récolte bbch"),
                "stade_cultural_min_bbch": ("stade cultural min (BBCH)",),
                "stade_cultural_max_bbch": ("stade cultural max (BBCH)", "tade cultural max (BBCH)"),
                "znt_arthropodes": ("ZNT arthropodes non cibles (en m)",),
                "znt_plantes": ("ZNT plantes non cibles (en m)",),
                "mentions_autorisees": ("mentions autorisees",),
                "intervalle_min_appli": ("intervalle minimum entre applications (jour)",),
            }
            for key, candidates in extra_columns.items():
                value = find_col(row, *candidates)
                if value:
                    entry[key] = value
            apply_usage_supplements(amm, entry, supplements)
            withdrawal = entry.get("date_retrait_usage")
            distribution = entry.get("date_fin_distribution")
            use_end = entry.get("date_fin_utilisation")
            if ((withdrawal and distribution and distribution < withdrawal)
                    or (withdrawal and use_end and use_end < withdrawal)
                    or (distribution and use_end and distribution > use_end)):
                entry["regulatory_dates_known"] = False
            entry["usage_key"] = usage_line_key(amm, entry)
            if amm not in usages_map:
                usages_map[amm] = []
            usages_map[amm].append(entry)

    # Trier par culture puis cible
    for amm in usages_map:
        usages_map[amm].sort(key=lambda x: (x.get("culture", ""), x.get("cible", "")))
        seen = {}
        for entry in usages_map[amm]:
            key = entry["usage_key"]
            seen[key] = seen.get(key, 0) + 1
            if seen[key] > 1:
                entry["usage_key"] = f"{key}:{seen[key]}"

    return usages_map


# Les textes E-Phy peuvent varier légèrement selon la campagne de données.
# Ces motifs excluent volontairement « avant floraison » et « fin de floraison »
# lorsqu'ils ne contiennent pas une interdiction explicite concernant les abeilles.
BEE_SPE8_RE = re.compile(r"\bSPe\s*8\b", re.IGNORECASE)
BEE_FLOWERING_RE = re.compile(
    r"ne\s+pas\s+appliquer\s+(?:durant|pendant)\s+(?:la\s+)?floraison",
    re.IGNORECASE,
)
BEE_PRESENCE_RE = re.compile(
    r"ne\s+pas\s+(?:utiliser|appliquer)\s+(?:en\s+présence|en\s+presence)\s+(?:des?\s+)?abeilles?",
    re.IGNORECASE,
)
BEE_OUTSIDE_PRESENCE_RE = re.compile(
    r"en\s+dehors\s+de\s+la\s+présence\s+(?:des?\s+)?abeilles?",
    re.IGNORECASE,
)
BEE_MENTION_RE = re.compile(r"abeilles?|pollinisateurs?", re.IGNORECASE)


def classify_bee_restriction(text):
    """Retourne le niveau abeilles d'un texte réglementaire, ou None.

    Le niveau « conditional » couvre les usages autorisés uniquement hors
    présence d'abeilles. Une simple mention de floraison sans interdiction
    explicite n'est jamais considérée comme une restriction SPe 8.
    """
    normalized = " ".join((text or "").split())
    if not normalized or not BEE_MENTION_RE.search(normalized):
        return None

    if BEE_FLOWERING_RE.search(normalized):
        return "restricted-during-flowering"
    if BEE_PRESENCE_RE.search(normalized):
        return "restricted-in-presence-of-bees"
    if BEE_OUTSIDE_PRESENCE_RE.search(normalized):
        return "conditional"
    if BEE_SPE8_RE.search(normalized):
        return "conditional"
    return None


def convert_bee_restrictions(csv_path):
    """Extrait les restrictions abeilles générales, indexées par AMM."""
    print(f"  Fichier : {csv_path}")
    restrictions = {}
    with open_csv(csv_path) as f:
        reader = csv.DictReader(f, delimiter=";")
        for row in reader:
            row = normalize_row(row)
            amm = find_col(row, "numero AMM", "N° AMM").strip()
            category = find_col(row, "catégorie de condition d’emploi", "categorie de condition d'emploi").strip()
            text = find_col(row, "condition d’emploi libelle", "condition d'emploi libelle").strip()
            if not amm or not text:
                continue
            # Les restrictions produit proviennent de la catégorie faune.
            if category and "faune" not in category.lower():
                continue
            level = classify_bee_restriction(text)
            if not level:
                continue
            bucket = restrictions.setdefault(amm, {
                "hasBeeRestriction": True,
                "levels": [],
                "restrictionCodes": [],
                "restrictionTexts": [],
                "source": "produits_condition_emploi_utf8.csv / Environnement faune",
            })
            if level not in bucket["levels"]:
                bucket["levels"].append(level)
            if BEE_SPE8_RE.search(text) and "SPe 8" not in bucket["restrictionCodes"]:
                bucket["restrictionCodes"].append("SPe 8")
            if text not in bucket["restrictionTexts"]:
                bucket["restrictionTexts"].append(text)

    for entry in restrictions.values():
        entry["levels"].sort()
        entry["restrictionCodes"].sort()
        entry["restrictionTexts"].sort()
    return restrictions


def dataset_metadata(data_dir):
    """Empreinte des trois fichiers exacts ; utilisable sans dépendance sur Expo."""
    hashes = {}
    for filename in ("products.json", "risk-phrases.json", "usages.json"):
        path = Path(data_dir) / filename
        if not path.exists():
            return {}
        hashes[filename] = "md5:" + hashlib.md5(path.read_bytes()).hexdigest()
    revision_input = json.dumps([SCHEMA_VERSION, hashes], sort_keys=True, separators=(",", ":"))
    return {
        "schema_version": SCHEMA_VERSION,
        "dataset_revision": hashlib.sha256(revision_input.encode("utf-8")).hexdigest(),
        "content_hashes": hashes,
    }


def update_manifest(update_date_str, products_count, risks_count, usages_count=None, data_dir=None):
    """Met à jour manifest.json dans assets/data/ du projet ET dans le dépôt phytocheck-data."""
    manifest_data = {
        "version": "1.0",
        "updated_at": update_date_str,
        "products_count": products_count,
        "risks_count": risks_count,
    }
    if usages_count is not None:
        manifest_data["usages_count"] = usages_count
        manifest_data["usage_regulatory_dates"] = {
            "source_url": EPHY_EXPORT_URL,
            "source_file": "produits_usages_utf8.csv",
            "note": "Données E-Phy - Anses ; dates par ligne, date_decision non assimilée au retrait sans source explicite. Seules les décisions ANSES font foi.",
        }

    data_dir = Path(data_dir) if data_dir else PROJECT_ROOT / "assets/data"
    manifest_data.update(dataset_metadata(data_dir))
    # ── 1. Toujours mettre à jour assets/data/manifest.json dans le projet ──
    local_manifest = data_dir / "manifest.json"

    # Le dépôt phytocheck-data contient aussi les métadonnées Article 53,
    # produites par un workflow indépendant. Une actualisation E-Phy ne doit
    # jamais les effacer lorsqu'elle régénère le manifest commun, ni les
    # remplacer par la copie locale plus ancienne : la plus récente l'emporte.
    emergency_authorizations = None
    usage_supplements = None
    manifest_candidates = [local_manifest, *MANIFEST_SEARCH_PATHS]
    for candidate in manifest_candidates:
        if not candidate.exists():
            continue
        try:
            previous_manifest = json.loads(candidate.read_text(encoding="utf-8-sig"))
            emergency = previous_manifest.get("emergency_authorizations")
            # Horodatages ISO 8601 UTC : l'ordre alphabétique est chronologique.
            if isinstance(emergency, dict) and (
                emergency_authorizations is None
                or str(emergency.get("updated_at") or "") > str(emergency_authorizations.get("updated_at") or "")
            ):
                emergency_authorizations = emergency
            supplements = previous_manifest.get("usage_supplements")
            if usage_supplements is None and isinstance(supplements, list):
                usage_supplements = supplements
        except (OSError, json.JSONDecodeError):
            continue

    if emergency_authorizations is not None:
        manifest_data["emergency_authorizations"] = emergency_authorizations
    if usage_supplements is not None:
        manifest_data["usage_supplements"] = usage_supplements

    try:
        with open(local_manifest, "w", encoding="utf-8") as f:
            json.dump(manifest_data, f, ensure_ascii=False, indent=2)
            f.write("\n")
        print(f"  assets/data/manifest.json mis à jour")
        print(f"  → updated_at={update_date_str}, products={products_count}, risks={risks_count}")
    except Exception as e:
        print(f"  AVERTISSEMENT : impossible de mettre à jour assets/data/manifest.json : {e}")

    # ── 2. Mettre à jour manifest.json dans phytocheck-data si trouvé ──
    manifest_path = None
    for candidate in MANIFEST_SEARCH_PATHS:
        if candidate.exists():
            manifest_path = candidate
            break
    if manifest_path is None:
        print(f"  INFO : phytocheck-data/manifest.json non trouvé dans les emplacements connus.")
        print(f"  Copiez assets/data/manifest.json vers phytocheck-data/manifest.json manuellement.")
        return
    try:
        with open(manifest_path, "w", encoding="utf-8") as f:
            json.dump(manifest_data, f, ensure_ascii=False, indent=2)
            f.write("\n")
        print(f"  phytocheck-data/manifest.json mis à jour : {manifest_path}")
    except Exception as e:
        print(f"  AVERTISSEMENT : impossible de mettre à jour phytocheck-data/manifest.json : {e}")


def update_product_service(ts_path, update_date_str):
    """Met à jour DB_UPDATE_DATE dans product-service.ts."""
    if not ts_path.exists():
        print(f"  AVERTISSEMENT : {ts_path} introuvable, mise à jour ignorée.")
        return

    content = ts_path.read_text(encoding="utf-8")
    content = re.sub(
        r'export const DB_UPDATE_DATE\s*=\s*"[^"]*"',
        f'export const DB_UPDATE_DATE = "{update_date_str}"',
        content,
    )
    ts_path.write_text(content, encoding="utf-8")
    print(f"  product-service.ts mis à jour : date={update_date_str}")



def update_bundle_manifest(data_context_path, update_date_str, products_count, risks_count, usages_count=None):
    """Met à jour BUNDLE_MANIFEST dans lib/data-context.tsx."""
    if not data_context_path.exists():
        print(f"  AVERTISSEMENT : {data_context_path} introuvable, mise à jour ignorée.")
        return

    content = data_context_path.read_text(encoding="utf-8")
    if 'import bundleManifest from "@/assets/data/manifest.json"' in content:
        # Le manifeste JSON est maintenant la seule source, y compris révision.
        return

    # Remplacer les valeurs dans BUNDLE_MANIFEST
    content = re.sub(
        r'updated_at:\s*"[^"]*"',
        f'updated_at: "{update_date_str}"',
        content,
    )
    content = re.sub(
        r'products_count:\s*\d+',
        f'products_count: {products_count}',
        content,
    )
    content = re.sub(
        r'risks_count:\s*\d+',
        f'risks_count: {risks_count}',
        content,
    )
    if usages_count is not None:
        content = re.sub(
            r'usages_count:\s*\d+',
            f'usages_count: {usages_count}',
            content,
        )

    data_context_path.write_text(content, encoding="utf-8")
    print(f"  data-context.tsx mis à jour : date={update_date_str}, produits={products_count}, risques={risks_count}")


def update_terms_database_date(update_date_str):
    """Met à jour la date de la base E-Phy dans les deux versions des CGU."""
    targets = (
        (
            TERMS_OF_SERVICE,
            r"(\*\*Date actuelle de la base\*\*\s*:\s*)[^\r\n]+",
            rf"\g<1>{update_date_str}",
        ),
        (
            TERMS_OF_SERVICE_HTML,
            r"(<p><strong>Date actuelle de la base</strong>\s*:\s*)[^<]+(</p>)",
            rf"\g<1>{update_date_str}\g<2>",
        ),
    )

    for document_path, pattern, replacement in targets:
        if not document_path.exists():
            print(f"  AVERTISSEMENT : {document_path} introuvable, mise à jour des CGU ignorée.")
            continue

        content = document_path.read_text(encoding="utf-8")
        updated_content, replacements = re.subn(pattern, replacement, content, count=1)
        if replacements != 1:
            print(f"  AVERTISSEMENT : date E-Phy introuvable dans {document_path.name}, mise à jour ignorée.")
            continue

        document_path.write_text(updated_content, encoding="utf-8")
        print(f"  {document_path.name} mis à jour : date E-Phy={update_date_str}")

def main():
    args = parse_args()
    products_csv = Path(args.products)
    risks_csv = Path(args.risks)
    pcp_csv = Path(args.pcp)
    usages_csv = Path(args.usages)
    conditions_csv = Path(args.conditions)
    out_dir = Path(args.out_dir)

    if args.bee_only:
        if not conditions_csv.exists():
            print(f"\nERREUR : Fichier conditions d'emploi introuvable : {conditions_csv}")
            sys.exit(1)
        out_dir.mkdir(parents=True, exist_ok=True)
        restrictions = convert_bee_restrictions(conditions_csv)
        bee_out = out_dir / "bee-restrictions.json"
        with open(bee_out, "w", encoding="utf-8") as f:
            json.dump(restrictions, f, ensure_ascii=False, separators=(",", ":"))
        print(f"  → Écrit : {bee_out} ({len(restrictions):,} AMM)")
        return

    # Vérifications
    if not products_csv.exists():
        print(f"\nERREUR : Fichier CSV produits introuvable : {products_csv}")
        print(f"  Placez '{products_csv.name}' dans : {products_csv.parent}")
        sys.exit(1)

    if not risks_csv.exists():
        print(f"\nERREUR : Fichier CSV risques introuvable : {risks_csv}")
        print(f"  Placez '{risks_csv.name}' dans : {risks_csv.parent}")
        sys.exit(1)

    out_dir.mkdir(parents=True, exist_ok=True)

    # ── Conversion produits E-Phy ────────────────────────────────────────────
    print("\n[1/5] Conversion du CSV produits E-Phy...")
    products = convert_products(products_csv)
    print(f"  → {len(products):,} produits E-Phy convertis")

    # ── Intégration PCP ──────────────────────────────────────────────────────
    pcp_count = 0
    if not args.no_pcp and pcp_csv.exists():
        print(f"\n[2/5] Intégration des produits PCP (Permis de Commerce Parallèle)...")
        pcp_products = convert_pcp(pcp_csv, products)
        pcp_count = len(pcp_products)
        products.extend(pcp_products)
        print(f"  → Total après intégration PCP : {len(products):,} produits")
    elif not args.no_pcp:
        print(f"\n[2/5] CSV PCP non trouvé ({pcp_csv.name}), étape ignorée.")
        print(f"  Pour inclure les PCP, placez '{pcp_csv.name}' dans : {pcp_csv.parent}")
    else:
        print(f"\n[2/5] Intégration PCP désactivée (--no-pcp).")

    # ── Sauvegarde products.json ─────────────────────────────────────────────
    products_out = out_dir / "products.json"
    with open(products_out, "w", encoding="utf-8") as f:
        json.dump(products, f, ensure_ascii=False, separators=(",", ":"))
    print(f"  → Écrit : {products_out}")

    # ── Conversion risques ───────────────────────────────────────────────────
    print("\n[3/6] Conversion du CSV phrases de risque...")
    risks = convert_risks(risks_csv)
    print(f"  → {len(risks):,} AMM avec phrases de risque")

    risks_out = out_dir / "risk-phrases.json"
    with open(risks_out, "w", encoding="utf-8") as f:
        json.dump(risks, f, ensure_ascii=False, separators=(",", ":"))
    print(f"  → Écrit : {risks_out}")

    # ── Conversion usages ────────────────────────────────────────────────────
    usages_count = None
    if not args.no_usages and usages_csv.exists():
        print(f"\n[4/6] Conversion du CSV usages des produits autorisés...")
        usages = convert_usages(usages_csv)
        usages_count = sum(len(v) for v in usages.values())
        usages_out = out_dir / "usages.json"
        with open(usages_out, "w", encoding="utf-8") as f:
            json.dump(usages, f, ensure_ascii=False, separators=(",", ":"))
        size_mb = os.path.getsize(usages_out) / 1024 / 1024
        print(f"  → Écrit : {usages_out} ({size_mb:.1f} Mo)")
    elif not args.no_usages:
        print(f"\n[4/6] CSV usages non trouvé ({usages_csv.name}), étape ignorée.")
        print(f"  Pour inclure les usages, placez '{usages_csv.name}' dans : {usages_csv.parent}")
    else:
        print(f"\n[4/6] Conversion usages désactivée (--no-usages).")

    bee_count = None
    if not args.no_bee and conditions_csv.exists():
        print("\n[5/7] Extraction des restrictions abeilles...")
        bee_restrictions = convert_bee_restrictions(conditions_csv)
        bee_count = len(bee_restrictions)
        bee_out = out_dir / "bee-restrictions.json"
        with open(bee_out, "w", encoding="utf-8") as f:
            json.dump(bee_restrictions, f, ensure_ascii=False, separators=(",", ":"))
        print(f"  → Écrit : {bee_out} ({bee_count:,} AMM)")
    elif not args.no_bee:
        print(f"\n[5/7] CSV conditions d'emploi non trouvé ({conditions_csv.name}), étape ignorée.")

    # Ne jamais annoncer la date d'exécution comme date officielle des données.
    source_date = parse_regulatory_date(args.source_date) if args.source_date else None
    if args.source_date and not source_date:
        raise ValueError("--source-date doit être une date source valide YYYY-MM-DD")
    existing_manifest = out_dir / "manifest.json"
    previous_date = json.loads(existing_manifest.read_text(encoding="utf-8")).get("updated_at") if existing_manifest.exists() else None
    if not source_date and not previous_date:
        raise ValueError("Date source inconnue : fournir --source-date depuis l’export officiel")
    today = date.fromisoformat(source_date).strftime("%d/%m/%Y") if source_date else previous_date
    if not args.no_update_ts:
        print("\n[6/7] Mise à jour de lib/product-service.ts...")
        update_product_service(PRODUCT_SERVICE, today)

    print("\n[7/8] Mise à jour de la date E-Phy dans les CGU...")
    update_terms_database_date(today)

    print("\n[8/8] Mise à jour de manifest.json et data-context.tsx...")
    update_manifest(today, len(products), len(risks), usages_count, out_dir)
    update_bundle_manifest(DATA_CONTEXT, today, len(products), len(risks), usages_count)

    # ── Résumé ───────────────────────────────────────────────────────────────
    print("\n" + "=" * 50)
    print("CONVERSION TERMINÉE")
    print(f"  Produits E-Phy    : {len(products) - pcp_count:,}")
    if pcp_count > 0:
        print(f"  Produits PCP      : {pcp_count:,}")
    print(f"  Total produits    : {len(products):,}")
    print(f"  AMM avec risques  : {len(risks):,}")
    if usages_count is not None:
        print(f"  Usages autorisés  : {usages_count:,}")
    if bee_count is not None:
        print(f"  AMM avec restriction abeilles : {bee_count:,}")
    print(f"  Date source      : {today}")
    print("=" * 50)
    print("\nFichiers mis à jour :")
    print(f"  ✓ assets/data/products.json")
    print(f"  ✓ assets/data/risk-phrases.json")
    if usages_count is not None:
        print(f"  ✓ assets/data/usages.json")
    if bee_count is not None:
        print(f"  ✓ assets/data/bee-restrictions.json")
    print(f"  ✓ lib/product-service.ts (DB_UPDATE_DATE)")
    print(f"  ✓ manifest.json (GitHub Pages)")
    print(f"  ✓ lib/data-context.tsx (BUNDLE_MANIFEST)")
    print(f"  ✓ CGU Markdown et HTML (date de la base E-Phy)")
    print("\nProchaines étapes :")
    print("  1. Vérifiez les changements : git diff")
    print("  2. Lancez : git add -A && git commit -m 'Mise à jour E-PHY' && git push")
    print("  3. Nouveau build : eas build --platform all --profile production")


if __name__ == "__main__":
    main()
