#!/usr/bin/env bash
# One-time setup of the free voucher OCR (Add Expense -> Auto Fetch Mode).
# Creates backend/ocr/.venv with RapidOCR (PaddleOCR models, onnxruntime, CPU only).
set -euo pipefail
cd "$(dirname "$0")"
python3 -m venv --without-pip .venv
curl -sS https://bootstrap.pypa.io/get-pip.py -o /tmp/get-pip.py
.venv/bin/python /tmp/get-pip.py -q
.venv/bin/pip install -q -r requirements.txt
# rapidocr depends on opencv-python (needs libGL, absent on servers): use the headless build only.
.venv/bin/pip uninstall -y -q opencv-python || true
.venv/bin/pip install -q --force-reinstall --no-deps opencv-python-headless
# Stronger (server) recognition model, used to re-read the date / amount / voucher-no areas.
mkdir -p models
if [ ! -s models/ch_PP-OCRv4_rec_server_infer.onnx ]; then
  curl -sSL -o models/ch_PP-OCRv4_rec_server_infer.onnx \
    https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_rec_server_infer.onnx
fi
echo "Voucher OCR ready: $(pwd)/.venv"
