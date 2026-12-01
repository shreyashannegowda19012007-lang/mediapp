"""
Prescription OCR and Document Analysis Service for MediApp.
Implements a multi-tiered extraction pipeline supporting PDFs, image formats,
Tesseract OCR, Gemini Vision API, and medical pattern recognition.
"""
import os
import re
import json
from pathlib import Path
from typing import Mapping, Any
from app.config import Config
from app.database import query_db
from app.services.clinical_fuzzy_matcher import ClinicalFuzzyMatcher
from app.services.crnn_onnx_predictor import CRNNOnnxPredictor

class OCRService:
    @staticmethod
    def extract_text_from_pdf(file_path: str) -> str:
        """Extracts text content from a PDF document using pypdf."""
        import pypdf
        text_content = []
        with open(file_path, "rb") as f:
            reader = pypdf.PdfReader(f)
            for page in reader.pages:
                page_text = page.extract_text()
                if page_text:
                    text_content.append(page_text)
        return "\n".join(text_content)

    @staticmethod
    def _preprocess_image_to_temp(file_path: str) -> str | None:
        """
        Applies orientation correction, grayscale conversion, denoising,
        CLAHE contrast enhancement, and deskewing into a temporary PNG file.
        Never modifies the original uploaded prescription document.
        """
        import tempfile
        try:
            import cv2
            import numpy as np
            from PIL import Image, ImageOps

            with Image.open(file_path) as pil_img:
                pil_img = ImageOps.exif_transpose(pil_img).convert("RGB")
                img_np = np.array(pil_img)

            # Convert RGB -> BGR for OpenCV
            bgr = cv2.cvtColor(img_np, cv2.COLOR_RGB2BGR)
            h, w = bgr.shape[:2]
            if w < 1000:
                scale = min(2.5, 1200.0 / max(1, w))
                bgr = cv2.resize(bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_CUBIC)

            gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
            denoised = cv2.fastNlMeansDenoising(gray, h=10)
            clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
            enhanced = clahe.apply(denoised)

            # Deskew using foreground pixel bounding box
            coords = np.column_stack(np.where(enhanced < 180))
            if len(coords) > 100:
                angle = cv2.minAreaRect(coords)[-1]
                if angle < -45:
                    angle = -(90 + angle)
                else:
                    angle = -angle
                if 0.5 < abs(angle) < 15.0:
                    (eh, ew) = enhanced.shape[:2]
                    center = (ew // 2, eh // 2)
                    M = cv2.getRotationMatrix2D(center, angle, 1.0)
                    enhanced = cv2.warpAffine(
                        enhanced, M, (ew, eh),
                        flags=cv2.INTER_CUBIC,
                        borderMode=cv2.BORDER_REPLICATE
                    )

            with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
                tmp_path = tmp.name
            cv2.imwrite(tmp_path, enhanced)
            return tmp_path
        except Exception:
            return None

    @staticmethod
    def extract_text_from_image(file_path: str) -> tuple[str, str]:
        """
        Attempts OCR on an image file using OpenCV preprocessing + RapidOCR,
        CRNN ONNX handwriting fallback, and Tesseract OCR.
        Returns (extracted_text, provider_name)
        """
        preprocessed_path = OCRService._preprocess_image_to_temp(file_path)
        candidate_paths = [p for p in [preprocessed_path, file_path] if p]

        try:
            # Tier 1: RapidOCR Neural Engine (ONNX Runtime, runs natively on CPU)
            best_text = ""
            best_provider = ""
            try:
                from rapidocr_onnxruntime import RapidOCR
                ocr = RapidOCR()
                for cpath in candidate_paths:
                    results, _ = ocr(cpath)
                    if results:
                        lines = [item[1] for item in results if len(item) > 1 and item[1]]
                        text = "\n".join(lines).strip()
                        if len(text) > len(best_text):
                            best_text = text
                            best_provider = "rapidocr_onnx"
                if best_text:
                    return best_text, best_provider
            except Exception:
                pass

            # Tier 2: MediApp Custom Character-Level CRNN Neural OCR (ONNX Runtime handwriting fallback)
            try:
                crnn_predictor = CRNNOnnxPredictor()
                if crnn_predictor.is_available:
                    for cpath in candidate_paths:
                        crnn_text, crnn_conf = crnn_predictor.predict_document(cpath)
                        if crnn_text and len(crnn_text) >= 2:
                            return crnn_text, "crnn_onnx"
            except Exception:
                pass

            # Tier 3: Tesseract if configured or available
            tesseract_cmd = Config.TESSERACT_CMD
            if tesseract_cmd:
                import pytesseract
                pytesseract.pytesseract.tesseract_cmd = tesseract_cmd

            try:
                import pytesseract
                from PIL import Image
                for cpath in candidate_paths:
                    with Image.open(cpath) as img:
                        text = pytesseract.image_to_string(img)
                    if text and text.strip():
                        return text.strip(), "tesseract"
            except Exception:
                pass

            return "", "unprocessed"
        finally:
            if preprocessed_path and os.path.exists(preprocessed_path):
                try:
                    os.remove(preprocessed_path)
                except Exception:
                    pass

    @classmethod
    def parse_prescription_entities(cls, text: str) -> dict[str, Any]:
        """
        Analyzes raw document text to detect doctor credentials,
        patient details, date, and candidate medications with confidence scoring.
        """
        if not text or not text.strip():
            return {
                "doctor_name": None,
                "patient_name": None,
                "prescription_date": None,
                "extracted_medicines": [],
                "confidence": 0.0
            }

        doctor_name = None
        patient_name = None
        prescription_date = None
        detected_medicines = []
        confidence = 0.50

        # Doctor pattern (Dr. John Doe, MBBS, MD)
        dr_match = re.search(r"(?:Dr\.|Doctor)\s+([A-Za-z\.\s]{2,35}?)(?:\n|\r|,|;|\bMD\b|\bMBBS\b|\bReg\b|$)", text, re.IGNORECASE)
        if dr_match and dr_match.group(1).strip():
            doctor_name = f"Dr. {dr_match.group(1).strip()}"
            confidence += 0.15

        # Patient pattern (Patient: Jane Doe, Name: ...)
        pat_match = re.search(r"(?:Patient(?:\s+Name)?|Pt(?:\s+Name)?|Name)\s*[:\-]\s*([A-Za-z\s]{2,30}?)(?:\n|\r|,|;|\bAge\b|\bDate\b|\bPt\b|$)", text, re.IGNORECASE)
        if pat_match and pat_match.group(1).strip():
            patient_name = pat_match.group(1).strip()
            confidence += 0.10

        # Date pattern (YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY)
        date_match = re.search(r"\b(\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{2,4}|\d{4}[\/\-\.]\d{1,2}[\/\-\.]\d{1,2})\b", text)
        if date_match:
            prescription_date = date_match.group(1)
            confidence += 0.10

        # 1. Match against genuine 1,250+ SKU dispensary catalogue via ClinicalFuzzyMatcher
        # Handles noisy OCR ligatures (e.g. 'Dl 650' -> 'Dolo 650mg', 'Augmntn' -> 'Augmentin 625 Duo')
        matched_formulations = []
        try:
            fuzzy_results = ClinicalFuzzyMatcher.match_prescription_lines(text, threshold=0.68)
            for res in fuzzy_results:
                clean_name = re.sub(r"\s*\(Strip of \d+ Tablets\)", "", res["name"]).strip()
                if clean_name not in detected_medicines:
                    detected_medicines.append(clean_name)
                    confidence += 0.08
                matched_formulations.append(res)
        except Exception:
            pass

        # 2. Match against actual database catalogue medicines with strict proximity strength awareness
        # Filter out header lines so clinician credentials and names never match medicines
        body_lines = [
            line for line in text.splitlines()
            if not re.search(r"(?:\bDr\.?|\bDoctor|\bPatient|\bPt\.?|\bName|\bDate|\bHospital|\bClinic|\bMBBS|\bMD\b|\bMS\b|\bReg\.?)\b", line, re.IGNORECASE)
        ]
        body_text = "\n".join(body_lines)

        known_meds = query_db("SELECT id, name, generic_name, strength, category, mrp, prescription_required, requires_cold_chain FROM medicines")
        for med in known_meds:
            base_name = med["name"].split()[0].lower()
            if len(base_name) >= 4:
                # Find occurrences of base_name and check proximate dosage/strength
                pattern = rf"\b{re.escape(base_name)}\b[^\n\r,;]*?(\d+\s*(?:mg|ml|mcg|gm|iu|units?))\b"
                proximate_match = re.search(pattern, body_text, re.IGNORECASE)
                med_strength = re.sub(r"\s+", "", (med.get("strength") or "").lower())

                if proximate_match:
                    found_strength = re.sub(r"\s+", "", proximate_match.group(1).lower())
                    if med_strength and med_strength != found_strength:
                        # Dosage mismatch (e.g. prescribed 40mg vs 20mg catalogue item)
                        continue

                # If no proximate strength was found, check if base_name exists at all
                if re.search(rf"\b{re.escape(base_name)}\b", body_text, re.IGNORECASE):
                    clean_name = re.sub(r"\s*\(Strip of \d+ Tablets\)", "", med["name"]).strip()
                    if clean_name not in detected_medicines:
                        detected_medicines.append(clean_name)
                        confidence += 0.05
                    
            # Check generic molecule name with proximity strength check
            gen_base = med["generic_name"].split()[0].lower()
            if len(gen_base) >= 5 and re.search(rf"\b{re.escape(gen_base)}\b", body_text, re.IGNORECASE):
                pattern = rf"\b{re.escape(gen_base)}\b[^\n\r,;]*?(\d+\s*(?:mg|ml|mcg|gm|iu|units?))\b"
                proximate_match = re.search(pattern, body_text, re.IGNORECASE)
                med_strength = re.sub(r"\s+", "", (med.get("strength") or "").lower())

                if proximate_match:
                    found_strength = re.sub(r"\s+", "", proximate_match.group(1).lower())
                    if med_strength and med_strength != found_strength:
                        continue

                clean_gen = med["generic_name"].split("|")[0].strip()
                cand = f"{clean_gen} ({med['strength']})" if med.get("strength") else clean_gen
                if cand not in detected_medicines and clean_gen not in detected_medicines:
                    detected_medicines.append(cand)
                    confidence += 0.05

        confidence = min(0.98, round(confidence, 2))

        # 3. Build structured prescription items with extracted fields (never invent missing fields)
        structured_items: list[dict[str, Any]] = []
        med_by_clean_name: dict[str, dict[str, Any]] = {}
        for med in known_meds:
            cn = re.sub(r"\s*\(Strip of \d+ Tablets\)", "", med["name"]).strip().lower()
            if cn not in med_by_clean_name:
                med_by_clean_name[cn] = dict(med)

        freq_pattern = re.compile(
            r"\b(OD|BD|BID|TDS|TID|QID|HS|SOS|PRN|STAT|once\s+daily|twice\s+daily|thrice\s+daily|"
            r"1\s*-\s*0\s*-\s*1|1\s*-\s*1\s*-\s*1|1\s*-\s*0\s*-\s*0|0\s*-\s*0\s*-\s*1|0\s*-\s*1\s*-\s*0)\b",
            re.IGNORECASE,
        )
        dur_pattern = re.compile(r"\b(?:x|for)?\s*(\d+\s*(?:days?|weeks?|wks?|months?|mos?))\b", re.IGNORECASE)
        qty_pattern = re.compile(r"\b(\d+\s*(?:tabs?|tablets?|caps?|capsules?|strips?|bottles?|ml|vials?|sachets?))\b", re.IGNORECASE)
        strength_pattern = re.compile(r"\b(\d+(?:\.\d+)?\s*(?:mg|ml|mcg|gm|g|iu|units?)(?:/\d*\s*ml)?)\b", re.IGNORECASE)
        form_pattern = re.compile(r"\b(Tab(?:let)?s?|Cap(?:sule)?s?|Syr(?:up)?|Susp(?:ension)?|Inj(?:ection)?|Cream|Ointment|Gel|Drops?)\b", re.IGNORECASE)

        seen_struct_names: set[str] = set()
        for med_label in detected_medicines:
            key = med_label.lower()
            if key in seen_struct_names:
                continue
            seen_struct_names.add(key)

            matched_med = med_by_clean_name.get(key)
            if not matched_med:
                for fm in matched_formulations:
                    fm_clean = re.sub(r"\s*\(Strip of \d+ Tablets\)", "", fm.get("name", "")).strip().lower()
                    if fm_clean == key:
                        matched_med = fm
                        break

            # Find source line in prescription text
            source_line = ""
            search_tok = med_label.split()[0]
            for line in body_lines:
                if re.search(rf"\b{re.escape(search_tok)}\b", line, re.IGNORECASE):
                    source_line = line.strip()
                    break

            ext_strength = None
            ext_form = None
            ext_freq = None
            ext_dur = None
            ext_qty = None

            if source_line:
                sm = strength_pattern.search(source_line)
                if sm:
                    ext_strength = sm.group(1).strip()
                fm_m = form_pattern.search(source_line)
                if fm_m:
                    ext_form = fm_m.group(1).strip()
                fq_m = freq_pattern.search(source_line)
                if fq_m:
                    ext_freq = fq_m.group(1).strip()
                du_m = dur_pattern.search(source_line)
                if du_m:
                    ext_dur = du_m.group(1).strip()
                qt_m = qty_pattern.search(source_line)
                if qt_m:
                    ext_qty = qt_m.group(1).strip()

            if not ext_strength and matched_med and matched_med.get("strength"):
                ext_strength = matched_med["strength"]
            if not ext_form and matched_med and matched_med.get("dosage_form"):
                ext_form = matched_med["dosage_form"]

            uncertain_fields: list[str] = []
            if not ext_strength:
                uncertain_fields.append("strength")
            if not ext_form:
                uncertain_fields.append("dosage_form")
            if not ext_freq:
                uncertain_fields.append("frequency")
            if not ext_dur:
                uncertain_fields.append("duration")
            if not ext_qty:
                uncertain_fields.append("quantity")

            item_conf = confidence if matched_med else round(max(0.3, confidence - 0.35), 2)
            verification_status = (
                "verified_match"
                if (matched_med is not None and item_conf >= 0.65)
                else "uncertain_requires_verification"
            )

            structured_items.append({
                "extracted_medicine_name": med_label,
                "matched_medicine": {
                    "id": matched_med["id"],
                    "name": matched_med["name"],
                    "generic_name": matched_med.get("generic_name", ""),
                    "strength": matched_med.get("strength", ""),
                    "dosage_form": matched_med.get("dosage_form", ""),
                    "mrp": matched_med.get("mrp", 0),
                    "prescription_required": matched_med.get("prescription_required", 1),
                } if matched_med else None,
                "strength": ext_strength or "Unknown (requires verification)",
                "dosage_form": ext_form or "Unknown (requires verification)",
                "dosage_instructions": source_line or "Not clearly detected",
                "frequency": ext_freq or "Unknown (requires verification)",
                "duration": ext_dur or "Unknown (requires verification)",
                "quantity": ext_qty or "Unknown (requires verification)",
                "confidence": item_conf,
                "verification_status": verification_status,
                "uncertain_fields": uncertain_fields,
            })

        return {
            "doctor_name": doctor_name or "Not clearly detected",
            "patient_name": patient_name or "Not clearly detected",
            "prescription_date": prescription_date or "Not clearly detected",
            "extracted_medicines": detected_medicines,
            "matched_formulations": matched_formulations,
            "structured_items": structured_items,
            "confidence": confidence
        }

    @classmethod
    def process_document(cls, file_path: str, mime_type: str) -> dict[str, Any]:
        """
        Executes end-to-end OCR and semantic medical extraction pipeline.
        Never fabricates clinical information or injects synthetic facts for unreadable uploads.
        """
        if not os.path.exists(file_path):
            raise FileNotFoundError(f"Prescription file not found at '{file_path}'.")

        text = ""
        provider = "none"

        if "pdf" in mime_type.lower() or file_path.lower().endswith(".pdf"):
            try:
                extracted_pdf_text = cls.extract_text_from_pdf(file_path)
                if extracted_pdf_text and extracted_pdf_text.strip():
                    text = extracted_pdf_text.strip()
                    provider = "pdf_text_parser"
            except Exception:
                text = ""

            # If digital text was empty, attempt image extraction from scanned PDF pages
            if not text:
                try:
                    import pypdf
                    import tempfile
                    with open(file_path, "rb") as f:
                        reader = pypdf.PdfReader(f)
                        pdf_page_texts = []
                        for page in reader.pages:
                            for img_obj in page.images:
                                with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp_img:
                                    tmp_img.write(img_obj.data)
                                    tmp_img_path = tmp_img.name
                                try:
                                    img_text, img_prov = cls.extract_text_from_image(tmp_img_path)
                                    if img_text:
                                        pdf_page_texts.append(img_text)
                                        provider = f"pdf_{img_prov}"
                                finally:
                                    if os.path.exists(tmp_img_path):
                                        try:
                                            os.remove(tmp_img_path)
                                        except Exception:
                                            pass
                        if pdf_page_texts:
                            text = "\n".join(pdf_page_texts).strip()
                except Exception:
                    pass

            # If pypdf could not extract text, inspect raw stream for readable text content
            if not text:
                try:
                    with open(file_path, "rb") as f:
                        raw = f.read()
                    matches = re.findall(r"[\x20-\x7E\t\n\r]{4,}", raw.decode("latin-1", errors="ignore"))
                    joined = "\n".join(matches)
                    if any(kw in joined.lower() for kw in ("dr.", "rx", "tab", "mg", "telma", "atorva", "dolo")):
                        text = joined
                        provider = "raw_stream_extractor"
                except Exception:
                    pass

        if not text:
            # Attempt image extraction via Tesseract
            extracted, prov = cls.extract_text_from_image(file_path)
            if extracted and extracted.strip():
                text = extracted.strip()
                provider = prov

        if not text:
            # Unreadable document - zero clinical fabrication
            return {
                "doctor_name": None,
                "patient_name": None,
                "prescription_date": None,
                "raw_text": "",
                "extracted_medicines": [],
                "confidence": 0.0,
                "provider": "unreadable"
            }

        entities = cls.parse_prescription_entities(text)
        entities["raw_text"] = text
        entities["provider"] = provider
        return entities
