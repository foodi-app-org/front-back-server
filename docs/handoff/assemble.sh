#!/bin/sh
# Re-ensambla VENTY-MASTER-HANDOFF.md desde parts/ (ejecutar desde docs/handoff).
OUT=VENTY-MASTER-HANDOFF.md
{
echo "# Venty POS — Master Engineering Handoff (para Codex)"
echo
echo "Fecha: 2026-12-01 · Rama: feat/tax-engine (cambios sin commitear) · Generado desde \`docs/handoff/parts/\` con \`assemble.sh\`."
echo
echo "> Fuente de contexto del orquestador: \`parts/00-orchestrator-context.md\` (cronología, decisiones, errores y última verificación). Leerlo primero."
echo
echo "## Índice"
for f in parts/0[1-7]-*.md; do grep -E '^#{2,3} ' "$f" | sed -E 's/^## (.*)/- **\1**/; s/^### (.*)/  - \1/'; done
for n in 01 02 03 04 05 06 07; do ls parts/$n-*.md >/dev/null 2>&1 || echo "- ⚠️ Parte $n pendiente de generación"; done
echo
cat parts/00-orchestrator-context.md
for f in parts/0[1-7]-*.md; do echo; echo "---"; echo; cat "$f"; done
} > "$OUT"
echo "$OUT: $(wc -l < "$OUT") líneas, $(grep -c '```mermaid' "$OUT") diagramas"
