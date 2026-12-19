# Entropic Tracker Bridge

> **Language / Langue :** [English](#english) · [Version FR](#version-fr)

---

### What's New (`v0.1.4`)
- **Zero-friction My Items auto-attach:** Automatically attaches to an already-open `account/inventory` tab or after SPA navigation from login, while keeping `host_permissions` and `content_scripts` strictly locked to `https://account.entropiauniverse.com/account/inventory*` (never touches login, deposit, or other account pages).
- **Safe Scan Now fallback:** If **Scan Now** is clicked while already connected (including mid-hunt), it triggers a normal native refresh without reloading the tab or resetting your hunt baseline. If the tab is not yet attached, it injects silently first and only falls back to a cache-bypass reload (`Ctrl+F5`) if needed.
- **Anti-throttle & MV3 resilience:** Keeps the My Items tab non-discardable (`autoDiscardable: false` on Chromium), uses a 30s keepalive alarm, and preserves `prevState` across MV3 Service Worker restarts.

### Autonomy Watchlist (`v0.1.2`)
To power real-time weapon, heal, extender, implant, and ammo autonomy without ever reading or transmitting your full inventory:
- The Bridge only reports exact `CARRIED` rows (`name`, `qty`, `ttValue`) matching a strict local whitelist (`watchedCarried`): the 6 standard ammo types (`Universal Ammo`, `Weapon Cells`, `BLP Pack`, `Synthetic Mind Essence`, `Mind Essence`, `Light Mind Essence`) plus the exact names of the weapons, amps, extenders, and Mindforce implant you declared in the Tracker.
- All other inventory items, Storage/Auction/Estate/Shop containers, avatar names, and total account values remain strictly ignored and never leave the browser tab.
- All communication stays strictly bound to `ws://127.0.0.1`.

## English

Minimal Open Source Manifest V3 browser extension for **[Entropic Tracker](https://entropic-tracker.com)** (Entropia Universe).

It reads MindArk's official **My Items** page in your browser, computes non-zero **CARRIED-only** TT deltas locally in memory, and relays them strictly to your local Entropic Parser on `127.0.0.1`.

### Privacy & Security Architecture

- **Strict URL Scope (`manifest.json`):** Content script and `host_permissions` are strictly scoped to `https://account.entropiauniverse.com/account/inventory*` with minimal permissions (`storage`, `alarms`, `scripting`). No `tabs` history permission is requested.
- **CARRIED-Only Diffs (`content.js`):** Ignores `STORAGE`, `AUCTION`, `ESTATE`, and `SHOP` movements and automatically cancels internal transfers between `CARRIED` and non-carried containers. Never reads or transmits your avatar name, account details, or total account value.
- **Zero Blind Polling (`background.js`):** 0 requests/hour when idle. Inventory refreshes are triggered only on-demand by the Tracker during active hunts or manually via **Scan Now** in the popup.
- **Built-In Live Feed (`background.js` & `popup.js`):** Open the **Live Feed** tab in the extension popup to inspect the last 60 raw JSON frames (TX/RX) exchanged with `127.0.0.1`, stored strictly in RAM via `chrome.storage.session` (zero extra permissions, cleared automatically on browser exit), with `[REDACTED]` token masking and live counts of locally ignored non-`CARRIED` rows and internal transfers.
- **Localhost Only:** Connects strictly to `ws://127.0.0.1:<port>/ws` using your local WebSocket token from Entropic Parser. Never contacts any remote server.

### Installation

#### Chrome / Brave / Edge (Chrome Web Store or Unpacked)

1. Install from the Chrome Web Store, or download and unzip `entropic-tracker-bridge-v0.1.4.zip` from the [Releases page](https://github.com/noty-b01/entropic-tracker-bridge/releases) (or clone this repository).
2. If installing unpacked: open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the extracted folder containing `manifest.json`.
3. Open the extension popup, paste your **Local WS Token** from Entropic Parser, and click **Connect**.

Keep MindArk's official **My Items** page (`https://account.entropiauniverse.com/account/inventory`) open in a tab while hunting.

#### Firefox

Requires **Firefox 140+**. Releases include a Mozilla-signed `.xpi` package (self-distributed via AMO).

1. Open the [Releases page](https://github.com/noty-b01/entropic-tracker-bridge/releases) in Firefox.
2. Click `entropic-tracker-bridge-v0.1.4-firefox.xpi` (or save it and install via `about:addons` -> **⚙** -> **Install Add-on From File...**).
3. Approve the permission prompt (scoped strictly to `account.entropiauniverse.com/account/inventory*`).
4. Open the extension popup, paste the **Local WS Token** from Entropic Parser, and click **Connect**.

> **For local development / testing from source:** You can also load the cloned folder temporarily via `about:debugging#/runtime/this-firefox` -> **Load Temporary Add-on...** -> select `manifest.json` (unloads when Firefox closes).

### Verify That It Only Talks to `127.0.0.1`

1. **Inspect the source:** `manifest.json`, `background.js`, `content.js`, `popup.html`, and `popup.js` are unminified plain files with zero external dependencies. In `background.js`, the only network endpoint is `ws://127.0.0.1:<port>/ws`.
2. **Inspect live traffic:**
   - Open the extension popup -> **Live Feed** tab to view raw TX/RX frames in real time.
   - **Chrome / Brave / Edge DevTools:** `chrome://extensions` -> **Entropic Tracker Bridge** -> **service worker** -> **Network** tab.
   - **Firefox DevTools:** `about:debugging#/runtime/this-firefox` -> **Inspect** next to **Entropic Tracker Bridge** -> **Network** tab.
   Only the local WebSocket connection to `127.0.0.1` appears.

---

## Version FR

Extension navigateur Manifest V3 minimale et Open Source pour **[Entropic Tracker](https://entropic-tracker.com)** (Entropia Universe).

Elle lit la page officielle **My Items** de MindArk dans ton navigateur, calcule uniquement les deltas TT non nuls des objets **CARRIED** en mémoire locale, et les relaie strictement à ton Entropic Parser local sur `127.0.0.1`.

### Architecture confidentialité & sécurité

- **Périmètre URL strict (`manifest.json`) :** Le script de contenu et `host_permissions` sont verrouillés exclusivement sur `https://account.entropiauniverse.com/account/inventory*` avec des permissions minimales (`storage`, `alarms`, `scripting`), sans permission `tabs`.
- **Deltas CARRIED uniquement (`content.js`) :** Ignore les mouvements `STORAGE`, `AUCTION`, `ESTATE` et `SHOP`, et annule automatiquement les transferts internes entre `CARRIED` et le stockage. Ne lit ni ne transmet jamais ton nom d'avatar, tes infos de compte ou la valeur totale de ton compte.
- **Zéro polling aveugle (`background.js`) :** 0 requête/heure au repos. Les rafraîchissements ne sont déclenchés qu'à la demande du Tracker pendant une chasse active, ou manuellement via le bouton **Scan Now** du popup.
- **Live Feed intégré (`background.js` & `popup.js`) :** Ouvre l'onglet **Live Feed** du popup pour inspecter les 60 dernières trames JSON brutes (TX/RX) échangées avec `127.0.0.1`, stockées uniquement en RAM via `chrome.storage.session` (aucune permission ajoutée, purgées automatiquement à la fermeture du navigateur), avec masquage `[REDACTED]` du token et compteurs des lignes hors `CARRIED` et transferts internes ignorés localement.
- **Localhost uniquement :** Se connecte exclusivement à `ws://127.0.0.1:<port>/ws` avec le token WebSocket local d'Entropic Parser. Ne contacte aucun serveur distant.

### Installation

#### Chrome / Brave / Edge (Chrome Web Store ou non empaquetée)

1. Installe depuis le Chrome Web Store, ou télécharge et dézippe `entropic-tracker-bridge-v0.1.4.zip` depuis la [page Releases](https://github.com/noty-b01/entropic-tracker-bridge/releases) (ou clone ce dépôt).
2. En mode non empaqueté : ouvre `chrome://extensions`, active le **Mode développeur**, clique sur **Charger l'extension non empaquetée** et sélectionne le dossier extrait contenant `manifest.json`.
3. Ouvre le popup de l'extension, colle ton **Local WS Token** d'Entropic Parser et clique sur **Connect**.

Garde l'onglet officiel **My Items** de MindArk (`https://account.entropiauniverse.com/account/inventory`) ouvert pendant tes sessions de chasse.

#### Firefox

Requiert **Firefox 140+**. Les Releases incluent un paquet `.xpi` signé par Mozilla (distribution autonome via AMO).

1. Ouvre la [page Releases](https://github.com/noty-b01/entropic-tracker-bridge/releases) dans Firefox.
2. Clique sur `entropic-tracker-bridge-v0.1.4-firefox.xpi` (ou enregistre-le puis installe-le via `about:addons` -> **⚙** -> **Installer un module depuis un fichier...**).
3. Valide la demande de permission (limitée à `account.entropiauniverse.com/account/inventory*`).
4. Ouvre le popup de l'extension, colle le **Local WS Token** d'Entropic Parser et clique sur **Connect**.

> **Développement / test depuis les sources :** Tu peux aussi charger le dossier cloné temporairement via `about:debugging#/runtime/this-firefox` -> **Charger un module complémentaire temporaire...** -> sélectionne `manifest.json` (se décharge à la fermeture de Firefox).


### Vérifier qu'elle ne communique qu'avec `127.0.0.1`

1. **Auditer le code source :** `manifest.json`, `background.js`, `content.js`, `popup.html` et `popup.js` sont des fichiers lisibles en clair sans aucune dépendance externe. Dans `background.js`, la seule cible réseau est `ws://127.0.0.1:<port>/ws`.
2. **Contrôler le trafic réseau en direct :**
   - Ouvre le popup de l'extension -> onglet **Live Feed** pour voir les trames TX/RX brutes en temps réel.
   - **DevTools Chrome / Brave / Edge :** `chrome://extensions` -> **Entropic Tracker Bridge** -> **service worker** -> onglet **Réseau**.
   - **DevTools Firefox :** `about:debugging#/runtime/this-firefox` -> **Examiner** sur **Entropic Tracker Bridge** -> **Réseau**.
   Seule la connexion WebSocket locale vers `127.0.0.1` apparaît.