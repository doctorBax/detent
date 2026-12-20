# Dizo — chart

- **What it is:** VPN client for Windows (Electron) and Android (WebView + libbox); shared React UI.
- **Brand:** black/white base, one user-selected accent (`green`, `blue`, `cyan`, `amber`, `pink`, `mono`) that only signals "connected" and live state. Onest + Golos Text. The glossy orb is the only glossy object (app icon, connect button, splash).
- **Product rules:** no glassmorphism, no gradient surfaces, no emoji as UI icons (server flags are SVG `flag-icons`; flag emoji exist only in mock/test data under `src/mock`), no decorative pulses or status dots without a text/shape backup, no buzzword copy.
- **Motion:** Apple-like: View Transitions push/pop (420 ms AppleSheet / 340 ms pop), tab cross-dissolve + sliding pill, sheet/menu/dialog/toast enter+exit, sheet drag-to-dismiss, reduced motion = 150 ms cross-fade.
- **Accepted exceptions:** emoji flag prefixes in `src/mock/bridge.ts` (mock data only); `DizoMark` orb on splash and notification icon (intentional brand object); the titlebar wordmark is plain text on purpose.
- **Platforms:** desktop Windows + macOS and Android; the website (`site/`) is static RU/EN, GitHub Pages, and uses the same tokens (Onest, black/white, signal green only, orb as the single glossy object).
