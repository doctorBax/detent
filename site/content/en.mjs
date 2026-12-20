const REPO = 'https://github.com/doctorBax/dizo';
const ISSUES = `${REPO}/issues`;

export default {
  htmlLang: 'en',
  meta: {
    'index.html': {
      title: 'Dizo — a VPN client for sing-box on Windows, macOS and Android',
      description: 'Dizo is a calm VPN client for sing-box: TUN and system proxy, subscriptions, smart routing, automatic failover. Windows, macOS, Android. Open source, MIT.',
    },
    'docs.html': {
      title: 'Documentation — Dizo',
      description: 'Installing and configuring Dizo on Windows, macOS and Android: subscriptions, routing, updates, diagnostics and frequently asked questions.',
    },
    'changelog.html': {
      title: 'Changelog — Dizo',
      description: 'Every public Dizo release: new features, fixes and build versions.',
    },
    'privacy.html': {
      title: 'Privacy policy — Dizo',
      description: 'What data Dizo keeps on your device, what optional error reports send, and what the website does.',
    },
  },
  ui: {
    skip: 'Skip to content',
    brandLabel: 'Dizo — home',
    navLabel: 'Main navigation',
    nav: {
      features: 'Features',
      download: 'Download',
      docs: 'Documentation',
      changelog: 'Changelog',
    },
    themeToDark: 'Switch to dark theme',
    themeToLight: 'Switch to light theme',
    orbOn: 'Dizo :D',
    orbOff: 'Dizo :\\',
    orbHint: 'Tap the orb to toggle its mood',
  },
  footer: {
    brandText: 'A VPN client for sing-box on Windows, macOS and Android. Open source under the MIT license.',
    columns: [
      {
        title: 'Product',
        links: [
          { label: 'Features', href: 'index.html#features' },
          { label: 'Download', href: 'index.html#download' },
          { label: 'Documentation', href: 'docs.html' },
        ],
      },
      {
        title: 'Resources',
        links: [
          { label: 'Changelog', href: 'changelog.html' },
          { label: 'GitHub', href: REPO, external: true },
          { label: 'Report an issue', href: ISSUES, external: true },
        ],
      },
      {
        title: 'Legal',
        links: [
          { label: 'Privacy policy', href: 'privacy.html' },
          { label: 'MIT license', href: `${REPO}/blob/master/LICENSE`, external: true },
        ],
      },
    ],
    bottomLeft: '© 2026 Dizo. MIT license.',
    bottomRight: 'A VPN client for sing-box.',
  },

  home: {
    hero: {
      h1: 'Client for sing-box',
      lead: 'Dizo connects Windows, macOS and Android to your own subscriptions and servers. TUN or system proxy, smart routing, automatic failover when a server stops responding — in one calm interface.',
      ctaDownload: 'Download {version}',
      ctaDocs: 'Documentation',
      facts: [
        { label: 'Platforms', value: 'Windows, macOS, Android' },
        { label: 'Core', value: 'sing-box 1.14.9' },
        { label: 'License', value: 'MIT, open source' },
      ],
      phoneShot: 'home',
      phoneAlt: 'Dizo home screen on a phone: green orb with a timer, Connected status and ping',
    },
    demoNote: 'App interface shown with demo data; server names are placeholders',
    footnotes: {
      label: 'Footnotes',
      refLabel: 'Footnote {n}',
      items: [
        'The app interface is shown with demo data: session time, ping and traffic are examples.',
        'Server and subscription names in screenshots are placeholders.',
        'Dizo does not sell subscriptions or VPN access: the app works with your own servers and subscriptions.',
      ],
    },
    features: {
      heading: 'What Dizo does',
      lead: 'The same interface on desktop and phone, the real sing-box core and settings you do not have to hunt for.',
      spotlights: [
        {
          id: 'control',
          title: 'One tap, everything visible',
          lead: 'The home screen shows only what matters while you are connected: status, session time, ping and the selected server. The connect control can sit at the top or under your thumb.',
          points: [
            { title: 'Two placements', body: 'A glossy round orb with the timer wrapped over it, or a capsule at the bottom of the screen.' },
            { title: 'Ping in sight', body: 'Best result measured through the tunnel itself, plus packet loss. Tap the ping to measure again.' },
            { title: 'Your accent', body: 'Six palettes: green, blue, cyan, amber, pink and monochrome. Colour means one thing only — connected.' },
            { title: 'Themes and languages', body: 'Dark, light or system theme; Russian and English interface.' },
          ],
          shots: [
            { file: 'home', alt: 'Dizo home screen with the round connect orb and a session timer' },
            { file: 'home-capsule', alt: 'Dizo home screen with the connect capsule at the bottom' },
          ],
        },
        {
          id: 'servers',
          title: 'Servers and subscriptions',
          lead: 'A subscription URL, separate configs or a server entered by hand. Dizo refreshes subscriptions, measures latency and shows the remaining traffic.',
          points: [
            { title: 'Formats', body: 'URL subscriptions, Xray/Happ subscriptions with an Auto balancer, and VLESS, VMess, Trojan, Shadowsocks, Hysteria2, TUIC and WireGuard links.' },
            { title: 'File import', body: 'sing-box JSON configs, Clash YAML and plain text lists all become one server list.' },
            { title: 'Ping and order', body: 'Fan-out ping through the core, sorting, pinned and hidden servers.' },
            { title: 'Subscription settings', body: 'User-Agent, HWID forwarding, allow HTTP and auto-refresh every 6, 12 or 24 hours, 3 or 7 days.' },
          ],
          shots: [
            { file: 'servers', alt: 'Dizo server list with flags, ping and a pinned server' },
            { file: 'add-server', alt: 'Dizo add subscription sheet' },
          ],
        },
        {
          id: 'stats',
          title: 'See what is happening',
          lead: 'Statistics show real traffic going through the tunnel: current speed, a five-minute chart and usage for the session, today and seven days.',
          points: [
            { title: 'Speed now', body: 'Incoming and outgoing throughput update in real time.' },
            { title: '5-minute chart', body: 'Two series — incoming and outgoing — with a legend and labels.' },
            { title: 'Connections', body: 'Active connections via the Clash API: host, rule, outbound chain, volume, and closing one or all of them.' },
            { title: 'Inspector can be hidden', body: 'If you do not need it, connection polling turns off in settings.' },
          ],
          shots: [
            { file: 'stats', alt: 'Dizo statistics screen: current speed, five-minute chart, session and today usage' },
          ],
        },
        {
          id: 'settings',
          title: 'Settings without digging',
          lead: 'Sections follow what you are trying to do: connection, routing, appearance, app, data and diagnostics. Close at hand are the things that affect the connection every day.',
          points: [
            { title: 'Four routing modes', body: 'Smart, all traffic, by rules and from subscription. Apps on desktop are picked from running processes or a file; on Android from the installed app list.' },
            { title: 'Automatic failover', body: 'If the current server stops responding, Dizo moves to the next one. When the internet drops, the server stays put and the app waits for the network.' },
            { title: 'Kill switch and reconnect', body: 'Block direct traffic in TUN mode when the tunnel drops, and reconnect automatically after a network change.' },
            { title: 'Updates', body: 'New version check under About and automatic subscription refresh.' },
          ],
          shots: [
            { file: 'settings', alt: 'Dizo settings screen with connection, routing, appearance, app, data and diagnostics sections' },
          ],
        },
      ],
      showcase: {
        heading: 'The same Dizo in a wide window',
        lead: 'On Windows and macOS the interface unfolds into a side rail: home, statistics and settings stay where you expect them.',
        shots: [
          { file: 'desktop-home', alt: 'Dizo home screen in a wide desktop window' },
          { file: 'desktop-stats', alt: 'Dizo statistics screen in a wide desktop window' },
        ],
      },
      extras: {
        heading: 'What else is inside',
        items: [
          { title: 'sing-box 1.14.9 core', body: 'TUN and system proxy on Windows, system proxy on macOS, TUN via VpnService and libbox on Android.' },
          { title: 'Android integration', body: 'A persistent notification with the selected server and a connect button, a Quick Settings tile, and clipboard backup.' },
          { title: 'Data stays on device', body: 'Settings, subscriptions and logs are stored locally. JSON backup export and import live under Data and diagnostics.' },
          { title: 'Optional error reports', body: 'Off by default; before sending, URL paths, tokens and home folder names are stripped from messages. <a href="privacy.html">Privacy policy</a>.' },
        ],
      },
    },
    download: {
      heading: 'Download Dizo',
      lead: 'Installers for Windows, macOS and Android. Free, open source under the MIT license.',
      meta: 'Latest version {version}, {date}',
      win: {
        meta: 'Windows 10/11, x64. NSIS installer.',
        cta: 'Download for Windows',
        note: 'The installer is not code-signed, so SmartScreen may warn you. Click More info, then Run anyway.',
      },
      mac: {
        meta: 'Apple Silicon and Intel, DMG.',
        armCta: 'Apple Silicon (arm64)',
        intelCta: 'Intel (x64)',
        note: 'Signed ad-hoc, without an Apple Developer ID. On first launch open System Settings, Privacy & Security, then Open Anyway.',
      },
      android: {
        meta: 'arm64-v8a and armeabi-v7a, APK.',
        cta: 'Download APK',
        note: 'Not published on Google Play. Allow installs from unknown sources when prompted.',
      },
      foot: 'Builds are published on GitHub Releases.',
      changelogLink: 'Changelog',
    },
    start: {
      heading: 'Connected in three steps',
      lead: 'Download the build for your platform, add a subscription or a server link and press connect. Dizo handles the rest.',
      steps: [
        { title: 'Install Dizo', body: 'Windows: run the installer. macOS: open the DMG and drag Dizo to Applications. Android: install the APK and allow installs from unknown sources.' },
        { title: 'Add a server', body: 'Open the server list, press + and paste a subscription URL or separate configs. A server can also be added by hand.' },
        { title: 'Connect', body: 'Pick a server and tap the orb or capsule. Ping, timer and status appear on the home screen.' },
      ],
      cta: 'Open documentation',
    },
  },

  docs: {
    title: 'Documentation',
    lead: 'Installing Dizo, adding servers, routing and answers to common questions.',
    tocLabel: 'Contents',
    sections: [
      {
        id: 'start',
        title: 'Getting started',
        html: `<p>Dizo is a VPN client for the <strong>sing-box</strong> core on Windows, macOS and Android. The app does not sell subscriptions and does not require an account: you add your own servers or a subscription URL.</p>
<ol class="steps-list">
<li><strong>Download the build</strong> for your platform on the <a href="index.html#download">download page</a>.</li>
<li><strong>Install and launch the app.</strong> On first launch you will see the home screen with the connect control.</li>
<li><strong>Add servers.</strong> Tap the server card on the home screen, then +. Choose Subscription, Links, File or Manual.</li>
<li><strong>Pick a server</strong> from the list and return to the home screen.</li>
<li><strong>Connect.</strong> Tap the orb or capsule — the session timer and ping appear on the home screen.</li>
</ol>
<div class="note"><strong>Tip.</strong> The first time you open the server list, Dizo measures ping for unmeasured servers once so you can see which one is closest.</div>`,
      },
      {
        id: 'windows',
        title: 'Windows',
        html: `<p>The Windows 10 and 11 (x64) build ships as an NSIS installer and installs into your user profile.</p>
<h3>First launch</h3>
<p>The installer is not code-signed, so SmartScreen may show a warning. Click More info, then Run anyway.</p>
<h3>Connection modes</h3>
<ul>
<li><strong>System proxy</strong> — Dizo starts a local proxy and sets it in the system settings. Traffic from apps that use the system proxy goes through the tunnel; Steam and some games ignore it.</li>
<li><strong>TUN</strong> — captures all system traffic, including games. TUN needs administrator rights: Windows shows a UAC prompt and Dizo restarts elevated.</li>
</ul>
<h3>Tray and autostart</h3>
<p>Under Settings → App you can enable launch at login and minimise to tray. The tray icon follows the selected accent colour.</p>`,
      },
      {
        id: 'macos',
        title: 'macOS',
        html: `<p>DMG builds are provided for Apple Silicon (arm64) and Intel (x64).</p>
<h3>First launch</h3>
<p>The build is signed ad-hoc, without an Apple Developer ID. If macOS refuses to open the app, go to System Settings → Privacy & Security and click Open Anyway. Or right-click Dizo in Applications and choose Open.</p>
<h3>Connection</h3>
<p>On macOS Dizo uses the <strong>system proxy</strong>: when connecting it sets HTTP, HTTPS and SOCKS proxies to <code>127.0.0.1</code> via <code>networksetup</code> and restores the previous settings on disconnect or quit. macOS may ask for an administrator password.</p>
<div class="note"><strong>TUN is not implemented on macOS yet.</strong> The mode is hidden in settings and the app always uses the system proxy.</div>
<h3>If a subscription fails to load</h3>
<p>Since version 0.1.12 Dizo tries three network paths — built-in Node fetch, Chromium's network stack and the system <code>curl</code> — and shows the exact error in the add-subscription form and in the log.</p>`,
      },
      {
        id: 'android',
        title: 'Android',
        html: `<p>The APK supports arm64-v8a and armeabi-v7a, is installed manually and is not published on Google Play.</p>
<h3>Installation</h3>
<ol class="steps-list">
<li>Download the APK from the <a href="index.html#download">download page</a>.</li>
<li>Open the file and allow installs from unknown sources if the system asks.</li>
<li>Launch Dizo and allow the app to create a VPN connection (VpnService).</li>
<li>On Android 13 and newer the app also asks for notification permission on first launch.</li>
</ol>
<h3>Notification and tile</h3>
<p>While the VPN is active, a persistent notification shows the selected server and a Connect or Disconnect button. A Dizo tile in Quick Settings turns the VPN on and off.</p>
<h3>Backup</h3>
<p>Settings and the server list can be exported as JSON and moved via the clipboard — for example from phone to desktop.</p>
<h3>IPv6</h3>
<p>Inside the tunnel IPv6 is rejected and DNS runs in IPv4-only mode so sites do not hang on servers without IPv6 support.</p>`,
      },
      {
        id: 'routing',
        title: 'Routing',
        html: `<p>The routing mode is selected under Settings → Routing. Active rules and Apps (on desktop) open from the same place.</p>
<h3>Four modes</h3>
<ul>
<li><strong>Smart</strong> — Russian domains and IPs go direct, ads are blocked, everything else goes through the tunnel.</li>
<li><strong>All traffic</strong> — all system traffic goes through the tunnel. In system proxy mode this only covers apps that use the system proxy; Steam and games need TUN.</li>
<li><strong>By rules</strong> — your own rules and Windows per-app rules: a process goes through the tunnel, direct or to the block list.</li>
<li><strong>From subscription</strong> — routing from the provider's config: Clash, sing-box and Xray/Happ configs (domains, GeoSite, IP, GeoIP, ports, processes).</li>
</ul>
<h3>Custom rules and DNS</h3>
<p>On the Active rules screen you can add custom rules: domain, domain with subdomains, keyword, IP or subnet, port or port range, application, GeoSite category or GeoIP country — routed through the tunnel, direct or blocked. They are checked before the built-in lists. Local networks and names always go direct, and ads are blocked before Russian domains bypass the tunnel.</p>
<p>DNS is split: local names and direct domains (Russian ones and your direct rules) use the system resolver, everything else uses DoH <span class="mono">1.1.1.1</span> through the tunnel. Before IP rules the core resolves the domain, so GeoIP rules work for domain connections too.</p>
<p>Under Apps on desktop you can pick a running process with its icon or an executable; on Android you pick an installed app (name and icon) to send it direct or blocked. Android updates are downloaded and installed right from About.</p>
<p>Under Apps on desktop you can pick a running process with its icon or an executable; on Android you pick an installed app (name and icon) to send it direct or blocked. Android updates are downloaded and installed right from About.</p>
<p>Changing the mode or rules while connected restarts the core so the changes apply immediately.</p>`,
      },
      {
        id: 'updates',
        title: 'Updates and subscriptions',
        html: `<h3>App updates</h3>
<p>Dizo checks for new versions via GitHub Releases. The version, check result and update button are under Settings → About.</p>
<h3>Subscription refresh</h3>
<p>Each subscription has its own settings: URL, name, User-Agent (Dizo, Happ, INCY, v2rayN, Clash or custom), HWID forwarding, allow HTTP, auto-refresh and interval — 6, 12 or 24 hours, 3 or 7 days. Overdue subscriptions refresh at launch.</p>
<h3>Xray/Happ subscriptions</h3>
<p>An array of Xray configs is imported as separate servers, and a <code>leastLoad</code> balancer (Auto) becomes a sing-box <code>urltest</code> group that picks the best channel by itself.</p>`,
      },
      {
        id: 'diagnostics',
        title: 'Diagnostics and data',
        html: `<h3>Log</h3>
<p>Settings → Data and diagnostics → Log collects core and app lines. The log can be copied and attached to a bug report.</p>
<h3>Error reports</h3>
<p>The Send error reports toggle lives under Settings → Data and diagnostics and is off by default. When enabled, errors from subscriptions, the tunnel, the core and the app are sent over HTTPS to Dizo's analytics server. Before sending, URL paths and query parameters, home folder names and control characters are removed from the message. See the <a href="privacy.html">privacy policy</a> for the full list of fields.</p>
<h3>Backup and data folder</h3>
<p>JSON settings export and import, the data folder shortcut and resetting settings are in the same section.</p>`,
      },
      {
        id: 'faq',
        title: 'Frequently asked questions',
        html: `<h3>Why do Windows and macOS warn about an unidentified developer?</h3>
<p>The builds are not signed with paid certificates: Windows uses SmartScreen, macOS uses Gatekeeper. Opening the app is described in the <a href="#windows">Windows</a> and <a href="#macos">macOS</a> sections.</p>
<h3>Is Dizo on Google Play or the App Store?</h3>
<p>No. Windows and macOS builds come from GitHub Releases, Android from an APK. The source code is open under the MIT license.</p>
<h3>Does TUN work on macOS?</h3>
<p>Not yet: macOS uses the system proxy. TUN is available on Windows and is always used on Android.</p>
<h3>Adding a subscription says the network is unavailable. What should I do?</h3>
<p>Update Dizo to 0.1.12 or newer: that release fixed macOS networking and added a detailed error message. Check the subscription URL and try enabling Allow HTTP in the subscription settings if the server serves configs without HTTPS.</p>
<h3>Where do I report a bug?</h3>
<p>Open an issue on <a href="${ISSUES}" rel="noopener">GitHub Issues</a> and include the app version, platform and log lines.</p>`,
      },
    ],
  },

  changelog: {
    title: 'Changelog',
    lead: 'Every public Dizo release since the first one. Before version 0.1.7 the app was called Detent — those notes are kept as published.',
    tocLabel: 'Versions',
    latestLabel: 'latest release',
    githubLabel: 'View on GitHub',
  },

  privacy: {
    title: 'Privacy policy',
    lead: 'Dizo is a local VPN client with no accounts, ads or cloud sync. This page explains what stays on your device and what can leave it — only if you choose to.',
    updated: 'Effective 20 December 2026',
    tocLabel: 'Sections',
    sections: [
      {
        id: 'local',
        title: 'What stays on your device',
        html: `<p>App settings, your server and subscription list, logs, traffic statistics and backups are stored locally in the Dizo data folder. The app does not create an account and does not sync this data between devices.</p>
<p>The path to the data folder is shown under Settings → Data and diagnostics → Data folder.</p>`,
      },
      {
        id: 'reports',
        title: 'Error reports (optional)',
        html: `<p>Under Settings → Data and diagnostics there is a Send error reports toggle. It is off by default: nothing is sent until you turn it on.</p>
<p>When it is on, errors from subscriptions, the tunnel, the core and the app are sent over HTTPS to <code>https://dizo.188.244.41.92.sslip.io/v1/errors</code>. A report contains:</p>
<ul>
<li>app version, platform and architecture, operating system version, interface language;</li>
<li>error source (core, tunnel, subscription or app) and the message text;</li>
<li>a small set of primitive context fields, such as connection phase or an error code.</li>
</ul>
<p>Before sending, the app removes URL paths and query parameters (keeping only the scheme and host), home folder names and control characters from the message. The report never includes subscription data, HWID, traffic history or visited sites.</p>
<p>The server keeps reports for 180 days and then deletes them automatically. The IP address is not written to the database and is used only in memory for rate limiting. Reports contain no persistent device or account identifier, so an already sent report cannot be linked to a specific user.</p>
<p>You can turn the toggle off at any time — no further reports will be sent.</p>`,
      },
      {
        id: 'traffic',
        title: 'Subscriptions and VPN traffic',
        html: `<p>Dizo connects to the servers and subscription URLs you specify. The app does not keep a history of visited sites and does not send traffic history anywhere. Subscription settings (User-Agent, HWID) are sent only to the subscription server they were configured for.</p>`,
      },
      {
        id: 'site',
        title: 'Website',
        html: `<p>This site is static and hosted on GitHub Pages. It has no first-party analytics, ads or cookies. The theme you choose is stored in your browser's local storage and is never sent anywhere. GitHub, as the hosting provider, may process technical connection data under its own privacy statement.</p>`,
      },
      {
        id: 'changes',
        title: 'Changes and contact',
        html: `<p>This policy may be updated together with the app; a new revision is published on this page with a new date. Questions are welcome on <a href="${ISSUES}" rel="noopener">GitHub Issues</a>.</p>`,
      },
    ],
  },
};
