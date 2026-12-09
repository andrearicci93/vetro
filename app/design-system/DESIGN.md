# Vetro design system

The design record is [`design/DESIGN.md`](../../design/DESIGN.md) (rules, page rules, layout, TV material, performance) with the mock-ups beside it.

This folder keeps what the code reads: `tokens.css` (copied into the dashboard's `:root`; `app/tests/dashboard-v2.test.cjs` fails if they drift apart, so change `tokens.css` first), `remote/` (the remote key pictures and `build.cjs`) and `index.html`, a reference page for the tokens.
