# UI_DIRECTIVE.md — Fire Overlay Design & Layout Specification

See the project design tokens and ISA-101 High-Performance HMI rules implemented in `web-ui/`:
- Quiet Normal (`#E2E8F0` canvas, `#FFFFFF` cards, `#F8FAFC` normal zones, `#16A34A` dot)
- Loud Abnormal: FIRE (`#DC2626` pulse), SUPPRESSION (`#2563EB` pulse), COMM LOSS (`#EA580C`), TROUBLE (`#D97706`), PC OFFLINE (`#6B7280`)
- Always combine Color + Icon + Text Label + Priority Order (1..6)
- 3-column fixed viewport (`100vh`, `overflow: hidden`): 56px Topbar, 260px Left Rail, Flex Center 2D SVG Map, 340px Right Issue Feed
- Operator-configurable 2D SVG Floor Map Editor (`id="zone_<key>"`, no hardcoded state colors)
- Strictly Read-Only hardware: zero Reset/Silence/Acknowledge panel buttons anywhere in UI
