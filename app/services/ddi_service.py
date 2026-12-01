"""
Clinical Drug-Drug Interaction (DDI) and Generic Recommendation Service.
Provides traceable pharmacological interaction checking and bioequivalent generic matching.
"""
import os
import json
import re
from typing import Sequence, Mapping, Any
from app.database import query_db

DATA_PATH = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data", "ddi_rules.json")

def normalize_substance_name(name: str) -> set[str]:
    """
    Extracts root active ingredient tokens from brand or chemical nomenclature,
    stripping salt radicals, hydrate prefixes, and dosage numerals.
    """
    clean = re.sub(r"[\(\)\[\]\{\},]", " ", name.lower())
    clean = re.sub(r"\b\d+(\.\d+)?\s*(mg|g|mcg|ml|iu|puff|%)\b", "", clean)
    
    # Strip common pharmaceutical salt counter-ions and dosage forms
    salts_and_forms = [
        "hydrochloride", "hcl", "sodium", "potassium", "maleate", "succinate",
        "tartrate", "fumarate", "mesylate", "besylate", "citrate", "sulfate",
        "phosphate", "calcium", "acetate", "gluconate", "hydrate", "dihydrate",
        "tablet", "capsule", "syrup", "suspension", "injection", "ointment", "drops", "cream", "gel"
    ]
    for s in salts_and_forms:
        clean = re.sub(rf"\b{s}\b", "", clean)
        
    parts = re.split(r"[\+\/&;]|\band\b", clean)
    tokens = {p.strip() for p in parts if len(p.strip()) >= 3}
    for p in parts:
        for word in p.split():
            if len(word) >= 3:
                tokens.add(word)
    return tokens

class DDIService:
    _rules_cache = None

    @classmethod
    def load_rules(cls) -> list[dict[str, Any]]:
        """Loads and caches clinical DDI ruleset from JSON data."""
        if cls._rules_cache is None:
            if os.path.exists(DATA_PATH):
                with open(DATA_PATH, "r", encoding="utf-8") as f:
                    cls._rules_cache = json.load(f)
            else:
                cls._rules_cache = []
        return cls._rules_cache

    @classmethod
    def check_interactions_for_medicines(cls, medicines: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
        """
        Analyzes a set of medicines for clinical drug-drug interactions.
        
        Args:
            medicines: Sequence of medicine dicts with 'id', 'name', 'generic_name'
            
        Returns:
            Dictionary with 'has_interactions', 'highest_severity', 'interactions' list,
            and safety medical disclaimer.
        """
        rules = cls.load_rules()
        detected = []
        highest_severity = "NONE"
        severity_rank = {"CONTRAINDICATED": 4, "MAJOR": 3, "MODERATE": 2, "MINOR": 1, "NONE": 0}

        # Build substance mapping for each medicine
        med_substances = []
        for med in medicines:
            combined_text = f"{med.get('generic_name', '')} {med.get('name', '')}"
            substances = normalize_substance_name(combined_text)
            med_substances.append({
                "medicine": med,
                "substances": substances
            })

        # Pairwise cross-comparison
        n = len(med_substances)
        for i in range(n):
            for j in range(i + 1, n):
                item1 = med_substances[i]
                item2 = med_substances[j]
                
                # Check against each clinical rule
                for rule in rules:
                    p1_name = rule["pair"][0].lower()
                    p2_name = rule["pair"][1].lower()
                    
                    match_direct = (
                        any(p1_name in s or s in p1_name for s in item1["substances"]) and
                        any(p2_name in s or s in p2_name for s in item2["substances"])
                    )
                    match_reverse = (
                        any(p2_name in s or s in p2_name for s in item1["substances"]) and
                        any(p1_name in s or s in p1_name for s in item2["substances"])
                    )
                    
                    if match_direct or match_reverse:
                        sev = rule.get("severity", "MODERATE").upper()
                        if severity_rank.get(sev, 0) > severity_rank.get(highest_severity, 0):
                            highest_severity = sev
                            
                        detected.append({
                            "medicine_a": item1["medicine"]["name"],
                            "medicine_b": item2["medicine"]["name"],
                            "substance_pair": rule["pair"],
                            "severity": sev,
                            "title": rule["title"],
                            "description": rule["description"],
                            "management": rule["management"]
                        })

        return {
            "has_interactions": len(detected) > 0,
            "interaction_count": len(detected),
            "highest_severity": highest_severity,
            "interactions": detected,
            "disclaimer": "This automated check evaluates known primary interactions. It is not an exhaustive substitute for consultation with a licensed pharmacist or physician."
        }

    @staticmethod
    def _parse_active_ingredients(generic_name: str) -> tuple[str, ...]:
        """Parses generic_name into a canonical sorted tuple of active ingredients."""
        if not generic_name:
            return tuple()
        base = generic_name.split("|")[0].lower()
        base = re.sub(r"[\(\)\[\]\{\}]", " ", base)
        base = re.sub(r"\b\d+(\.\d+)?\s*(mg|g|gm|mcg|ug|ml|iu|puff|%)(/\s*\d*(\.\d+)?\s*(ml|g))?\b", "", base)
        salt_counterions = [
            "hydrochloride", "hcl", "sodium", "potassium", "maleate", "succinate",
            "tartrate", "fumarate", "mesylate", "besylate", "citrate", "sulfate",
            "sulphate", "phosphate", "calcium", "acetate", "gluconate",
            "monohydrate", "dihydrate", "trihydrate", "hydrate", "anhydrous",
            "ip", "bp", "usp"
        ]
        for s in salt_counterions:
            base = re.sub(rf"\b{s}\b", "", base)
        parts = re.split(r"[\+\/&;]|\band\b|,", base)
        cleaned = []
        for p in parts:
            tok = re.sub(r"\s+", " ", p).strip()
            if len(tok) >= 3:
                cleaned.append(tok)
        return tuple(sorted(set(cleaned)))

    @staticmethod
    def _normalize_strength(strength: str) -> str:
        if not strength:
            return ""
        s = strength.lower().strip()
        s = re.sub(r"\s+", "", s)
        s = s.replace("gm", "g").replace("mcg", "ug")
        if "+" in s:
            parts = sorted([p.strip() for p in s.split("+") if p.strip()])
            return "+".join(parts)
        return s

    @staticmethod
    def _dosage_form_group(dosage_form: str) -> tuple[str, str]:
        """Returns (route, canonical_form_group)."""
        f = (dosage_form or "").strip().lower()
        if f in ("syrup", "suspension", "oral suspension", "oral solution", "solution", "elixir", "oral liquid"):
            return ("oral", "oral_liquid")
        if f in ("tablet", "tablets", "tab"):
            return ("oral", "tablet")
        if f in ("capsule", "capsules", "cap"):
            return ("oral", "capsule")
        if f in ("injection", "injectable", "vial", "ampoule", "infusion"):
            return ("parenteral", "injection")
        if f in ("cream", "ointment", "gel", "lotion", "topical"):
            return ("topical", f)
        if f in ("drops", "eye drops", "ear drops", "nasal drops"):
            return ("drops", f)
        if f in ("inhaler", "mdi", "dpi", "rotacaps", "respules"):
            return ("inhalation", f)
        if f in ("spray", "nasal spray"):
            return ("nasal", f)
        return ("other", f)

    @staticmethod
    def _extract_release_type(name: str, strength: str, dosage_form: str) -> str:
        combined = f" {name} {strength} {dosage_form} ".lower()
        modifiers = [
            "sr", "er", "xr", "cr", "dr", "mr", "xl", "la", "pr",
            "sustained", "extended", "controlled", "delayed", "retard", "modified"
        ]
        found = sorted({m for m in modifiers if re.search(rf"\b{m}\b", combined)})
        return "+".join(found) if found else "immediate"

    @classmethod
    def get_generic_alternatives(cls, medicine_id: int) -> dict[str, Any]:
        """
        Strict structured medicine equivalence matching engine.
        Verifies:
          1. Exact active ingredient(s) (including all combination ingredients)
          2. Strength & concentration
          3. Compatible dosage form & route of administration
          4. Release characteristics (immediate vs extended/sustained/delayed)

        Separates results into:
          - Category A: Verified generic equivalents (`alternatives`)
          - Category B: Other therapeutic alternatives (`therapeutic_alternatives`, never labelled generic)
          - Category C: "No verified generic equivalent found." when Category A is empty
        """
        target = query_db("SELECT * FROM medicines WHERE id = ?", (medicine_id,), one=True)
        if not target:
            return {
                "target_medicine": None,
                "has_alternatives": False,
                "has_verified_generic": False,
                "alternatives": [],
                "therapeutic_alternatives": [],
                "category_c_message": "Medicine not found.",
            }

        target_dict = dict(target)
        target_ingredients = cls._parse_active_ingredients(target["generic_name"])
        target_strength = cls._normalize_strength(target["strength"])
        target_route, target_form_group = cls._dosage_form_group(target["dosage_form"])
        target_release = cls._extract_release_type(target["name"], target["strength"], target["dosage_form"])
        target_mrp = float(target["mrp"] or 0)

        # Fetch live price & stock across pharmacies
        inv_row = query_db("""
            SELECT COALESCE(MIN(unit_price), ?) as best_price,
                   COALESCE(MAX(stock_quantity), 0) as max_stock
            FROM pharmacy_inventory
            WHERE medicine_id = ? AND is_available = 1 AND stock_quantity > 0
        """, (target_mrp, medicine_id), one=True)
        target_effective_price = float(inv_row["best_price"]) if inv_row and inv_row["best_price"] is not None else target_mrp

        all_candidates = query_db("""
            SELECT m.id, m.name, m.generic_name, m.strength, m.dosage_form, m.category,
                   m.manufacturer, m.mrp, m.prescription_required,
                   COALESCE(MIN(CASE WHEN pi.is_available = 1 AND pi.stock_quantity > 0 THEN pi.unit_price END), m.mrp) as unit_price,
                   COALESCE(MAX(CASE WHEN pi.is_available = 1 THEN pi.stock_quantity ELSE 0 END), 0) as stock_quantity
            FROM medicines m
            LEFT JOIN pharmacy_inventory pi ON m.id = pi.medicine_id
            WHERE m.id != ?
            GROUP BY m.id
            ORDER BY unit_price ASC, m.mrp ASC
        """, (medicine_id,))

        category_a: list[dict[str, Any]] = []
        category_b: list[dict[str, Any]] = []

        for cand in all_candidates:
            cand_ingredients = cls._parse_active_ingredients(cand["generic_name"])
            cand_strength = cls._normalize_strength(cand["strength"])
            cand_route, cand_form_group = cls._dosage_form_group(cand["dosage_form"])
            cand_release = cls._extract_release_type(cand["name"], cand["strength"], cand["dosage_form"])

            cand_price = float(cand["unit_price"] if cand["unit_price"] is not None else cand["mrp"])
            savings_amount = round(target_effective_price - cand_price, 2)
            is_cheaper = savings_amount > 0.01
            savings_pct = round((savings_amount / target_effective_price) * 100, 1) if is_cheaper and target_effective_price > 0 else 0.0

            ingredients_match = bool(target_ingredients and cand_ingredients == target_ingredients)
            strength_match = bool(target_strength and cand_strength == target_strength)
            form_match = (target_route == cand_route and target_form_group == cand_form_group)
            release_match = (target_release == cand_release)

            if ingredients_match and strength_match and form_match and release_match:
                category_a.append({
                    "id": cand["id"],
                    "name": cand["name"],
                    "generic_name": cand["generic_name"],
                    "active_ingredients": list(cand_ingredients),
                    "strength": cand["strength"],
                    "dosage_form": cand["dosage_form"],
                    "route": cand_route,
                    "release_type": cand_release,
                    "manufacturer": cand["manufacturer"],
                    "price": round(cand_price, 2),
                    "mrp": round(float(cand["mrp"] or cand_price), 2),
                    "stock_quantity": int(cand["stock_quantity"] or 0),
                    "in_stock": int(cand["stock_quantity"] or 0) > 0,
                    "is_cheaper": is_cheaper,
                    "savings_pct": savings_pct,
                    "savings_amount": savings_amount if is_cheaper else 0.0,
                    "match_category": "A",
                    "match_type": "Category A — Verified Generic Equivalent",
                    "is_bioequivalent": True,
                    "verification_status": "Verified Active Ingredient, Strength, Form & Release Match",
                    "rx_required": bool(cand["prescription_required"]),
                })
            elif (
                (cand["category"] == target["category"] or bool(set(target_ingredients) & set(cand_ingredients)))
                and form_match
                and len(category_b) < 5
            ):
                category_b.append({
                    "id": cand["id"],
                    "name": cand["name"],
                    "generic_name": cand["generic_name"],
                    "active_ingredients": list(cand_ingredients),
                    "strength": cand["strength"],
                    "dosage_form": cand["dosage_form"],
                    "route": cand_route,
                    "release_type": cand_release,
                    "manufacturer": cand["manufacturer"],
                    "price": round(cand_price, 2),
                    "mrp": round(float(cand["mrp"] or cand_price), 2),
                    "stock_quantity": int(cand["stock_quantity"] or 0),
                    "in_stock": int(cand["stock_quantity"] or 0) > 0,
                    "is_cheaper": is_cheaper,
                    "savings_pct": savings_pct,
                    "savings_amount": savings_amount if is_cheaper else 0.0,
                    "match_category": "B",
                    "match_type": "Category B — Other Therapeutic Alternative (Different Active Ingredient / Strength — Requires Professional Review)",
                    "is_bioequivalent": False,
                    "requires_professional_review": True,
                    "rx_required": bool(cand["prescription_required"]),
                })

        has_verified = len(category_a) > 0
        return {
            "target_medicine": {
                **target_dict,
                "effective_price": round(target_effective_price, 2),
                "active_ingredients": list(target_ingredients),
                "release_type": target_release,
            },
            "has_alternatives": has_verified,
            "has_verified_generic": has_verified,
            "alternatives": category_a,
            "therapeutic_alternatives": category_b,
            "category_c_message": None if has_verified else "No verified generic equivalent found.",
        }
