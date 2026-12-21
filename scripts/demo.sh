#!/usr/bin/env bash
set -euo pipefail

echo "================================================================"
echo "  Pay4All — Stellar Hacks: Full Orbit (Protocol 30 'Bell') Demo"
echo "================================================================"

if [ ! -d "node_modules" ]; then
  echo "[1/3] Installing root dependencies..."
  npm install
fi

if [ ! -d "web/node_modules" ]; then
  echo "[2/3] Installing web dependencies..."
  npm --prefix web install
fi

echo "[3/3] Verifying live Stellar Testnet contract state..."
npm run verify:testnet

echo ""
echo "Starting Pay4All Relayer API (http://localhost:3001) + Web Dashboard (http://localhost:5173)..."
echo "Tip: Run 'npm run deploy:testnet' first if you want your own fresh funded Testnet keys for interactive writes."
npm run demo
