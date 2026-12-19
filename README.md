# Detent

Спокойный, точный VPN-клиент для **sing-box** в эстетике Apple (без Liquid Glass).
Windows-приложение: Electron + React + TypeScript, ядро — настоящий `sing-box v1.14.9`,
поставляемый рядом с приложением. Android-приложение: WebView-интерфейс + тот же `sing-box`,
встроенный в процесс как `libbox` (VpnService).

- Дизайн-система и анти-слоп правила: [DESIGN.md](DESIGN.md)
- Android-сборка: [android/README.md](android/README.md)
- Готовые артефакты: `release/Detent-Setup-<версия>.exe` (установщик Windows) и
  `release/Detent-android-<версия>.apk`
- Выверенные факты по sing-box 1.14.9, Clash API, Windows и Chumpy: [`research/*-spec.md`](research)

## Запуск

Нужен Node.js 24+ (только для сборки/разработки).

```powershell
cd C:\PROJECTS\detent
npm install
npm start            # собирает main + renderer и запускает Electron
```

Если при `npm install` скрипты установки были заблокированы и Electron не скачался:

```powershell
node node_modules/electron/install.js
```

Полезные команды:

| Команда | Что делает |
| --- | --- |
| `npm start` | Сборка и запуск настоящего приложения |
| `npm run build` | `esbuild` для `electron/` → `dist/main`, `dist/preload`; `vite build` → `dist/renderer` |
| `npm run dist:win` | Сборка установщика Windows → `release/Detent-Setup-<версия>.exe` (NSIS, electron-builder) |
| `npm run dist:android` | Сборка APK → `release/Detent-android-<версия>.apk` (см. [android/README.md](android/README.md)) |
| `npm test` | Юнит-тесты (движок туннеля, конфиг против настоящего `sing-box check`, парсеры ссылок) |
| `npm run test:e2e` | **Реальный** e2e: Electron + sing-box + локальные Shadowsocks-серверы + системный прокси Windows. С `DETENT_E2E_EXE=<путь к Detent.exe>` тот же сценарий гоняется по установленной упакованной сборке |
| `npm run test:android` | Логика Android-интерфейса в Chrome с mock-мостом (подписка, ссылки, ping, connect, конфиг для libbox) |
| `npm run typecheck` | `tsc --noEmit` для renderer и electron |
| `npm run icons` | Перегенерация иконок приложения/трея/Android из SVG (`scripts/make-icons.mjs`) |
| `npm run dev:web` | UI-превью в браузере на `http://localhost:5199` (mock-мост, без ядра) |
| `npm run shots` | Скриншоты UI-состояний через Playwright (нужен `dev:web`) |

## Что умеет

**Главный экран**
- Два режима кнопки подключения: круглая сверху (таймер внутри, как в Happ) и капсула «под большой палец»
  внизу (таймер и пинг — над карточкой сервера).
- **Цвет подключения настраивается** («Настройки → Внешний вид → Акцент при подключении»): зелёный
  (по умолчанию), синий, голубой, янтарный, розовый или «без цвета» — тогда «подключено» показывается
  чистой инверсией (белое на чёрном / чёрное на белом). Акцент меняет и живые индикаторы, и активные
  переключатели; `settings.accentColor` сохраняется, старый `greenAccent` поддерживается для миграции.
- Круглая кнопка: тонкое кольцо вокруг; пока движок занят (подключение/поиск/переключение), по кольцу
  бежит дуга; в спокойных состояниях на окантовке ничего не рисуется.
- **Пинг всегда виден** на главной; нажатие — перемер.
- Выбранный сервер — карточка; список серверов открывается только по ней.
- Контекстные уведомления: авто-переключение (откуда → куда и во сколько), пропажа интернета, пауза failover.

**Подключение и авто-переключение (failover)**
- Ядро — `sing-box`: режим **системного прокси** (mixed inbound на `127.0.0.1` + WinINET-прокси в реестре)
  или **TUN** (нужны права администратора; приложение подскажет и запросит UAC в упакованной сборке).
- Все видимые серверы — участники одного selector-а `proxy`, поэтому переключение — это один атомарный
  вызов Clash API (`PUT /proxies/proxy`) **без перезапуска ядра**.
- Health-пробы каждые 3.5 с через само ядро. Сервер считается мёртвым после 3 подряд неудачных проб.
- Тормоза против «прыжков»: порог 3 пробы, пауза 45 с между авто-переключениями, не более 3 авто-переключений
  за 10 минут, затем пауза failover на 5 минут.
- **Пропал интернет (лифт, электричка):** монитор сети (физические интерфейсы + TCP/DNS-пробы) переводит
  движок в `waiting-network` — пробы и failover заморожены, сервер не меняется, таймер сессии замирает.
  Когда сеть вернулась — сначала проверяется **текущий** сервер; переключение происходит только если он
  действительно не отвечает.
- Во время поиска нового сервера движок периодически перепроверяет исходный сервер: если он ожил —
  остаёмся на нём, пользователь не видит смены.
- Снимок `TunnelSnapshot` объявляет цель переключения (`targetServerId`) **до** завершения — UI и движок
  меняют состояние синхронно, «подключено к старому серверу» после failover невозможно.
- Падение ядра → перезапуск с backoff и восстановлением сессии; системный прокси при этом сразу возвращается.

**Системный прокси Windows**
- Снимок `HKCU\…\Internet Settings` (ProxyEnable/ProxyServer/ProxyOverride/AutoConfigURL) → маркер
  `win-sysproxy.json` → включение → уведомление WinINET (`notify-wininet.exe`).
- Восстановление точного снимка при отключении, выходе, завершении сеанса Windows (`session-end`),
  неожиданном падении ядра и при следующем запуске после аварийного завершения.

**Профили и импорт**
- Подписки по URL: пресеты User-Agent (Detent / Happ / INCY / v2rayN / Clash / свой), HWID-заголовки,
  `profile-title` (включая `base64:`), `subscription-userinfo`, `profile-update-interval`,
  автообновление по расписанию, ручное обновление, ошибки обновления видны в списке.
- Ссылки: `vless://` (Reality/TLS/ws/grpc/http/httpupgrade), `vmess://` (base64 JSON и URI), `trojan://`,
  `ss://` (SIP002, legacy, плагин obfs), `socks://`, `http(s)://`, `hysteria2://`/`hy2://` (obfs, up/down),
  `tuic://`, `wireguard://` и `.conf`.
- Файлы и вставка: JSON sing-box (`outbounds`/`endpoints`/одиночный outbound), Clash YAML (`proxies`),
  base64-списки ссылок, обычные списки.
- Ручное добавление; закрепление, скрытие, удаление, сортировка; замер пинга всех серверов
  (через отдельное probe-ядро, работает и в отключённом состоянии).
- Дедупликация по содержимому outbound'а; при обновлении подписки сохраняются id, закрепление, скрытие,
  история пинга и использования.

**Маршрутизация**
- Режимы `smart` (RU-домены и RU-IP напрямую, реклама — в блок, остальное — в туннель), `all`, `rules`
  (+ блок QUIC UDP/443). Локальные сети и имена — всегда напрямую; DNS: локальный резолвер для
  локальных имён, DoH `1.1.1.1` через туннель для остального.
- В режиме `rules` каждое необязательное правило (RU-домены, RU-IP, реклама, QUIC) включается своим
  тумблером на экране «Активные правила» (`settings.rulesConfig`). Выключенное правило не попадает в
  конфиг (и его удалённый rule-set не скачивается), трафик уходит по правилам ниже; смена тумблера при
  активном туннеле перезапускает ядро. `smart` — фиксированный пресет и тумблеры игнорирует.
- **Прокси для приложений** (`settings.appRules`): правила по имени процесса (`steam.exe`, `qbittorrent.exe`, …)
  → через туннель / напрямую / в блок. Работают во всех режимах маршрутизации на ПК (sing-box `process_name`),
  добавляются и переключаются на экране «Настройки → Маршрутизация → Приложения»; смена правил при
  активном туннеле перезапускает ядро.
- Режим «Из подписки» использует правила маршрутизации из выбранной подписки: Clash YAML `rules:`
  (`DOMAIN`, `DOMAIN-SUFFIX`, `DOMAIN-KEYWORD`, `IP-CIDR`, `GEOIP`, `PROCESS-NAME`, `MATCH`) и простые
  `route.rules`/`route.final` из sing-box JSON. Если в подписке правил нет — весь трафик идёт через туннель.
  `GEOIP` подтягивает соответствующий `geoip-<cc>.srs` через туннель.
- Выбор «Весь трафик» в режиме «Системный прокси» показывает подтверждение: Steam и игры игнорируют
  системный прокси, поэтому после нажатия ОК приложение переключается на TUN (при необходимости — UAC и
  перезапуск от администратора). На главной рядом с сервером — чип активного режима (`TUN` / `Прокси`).
- **Kill switch** (`settings.killSwitch`): на Android включает `VpnService.Builder.setBlocking(true)`;
  на Windows подготовлена блокировка через брандмауэр (`electron/net/killswitch.ts`, требует прав администратора).
- **Авто-переподключение**: смена сетевого интерфейса на ПК (Wi‑Fi ↔ Ethernet) и Android
  (`ConnectivityManager` + `network changed`), плюс повторные попытки после неожиданного обрыва VPN на Android
  (`settings.autoReconnect`).
- Удалённые rule-set'ы (`geosite-category-ru`, `geoip-ru`, `geosite-category-ads-all`) скачиваются через
  туннель и кешируются; если на старте скачать не удалось — ядро автоматически перезапускается без них.
- Экран «Активные правила» строится тем же планом, что уходит в конфиг ядра. Режим маршрутизации
  переключается там же (карточка «Режим») и в «Настройки → Маршрутизация»:
  Умный / Весь трафик / По правилам / Из подписки. При активном туннеле смена режима перезапускает
  ядро с новым конфигом (на ПК и на Android).

**Статистика и инспектор**
- Скорость сейчас, график за 5 минут (входящие/исходящие), сессия, сегодня, 14 дней, лента событий движка.
- **Инспектор трафика:** живые соединения (хост, правило, цепочка outbound'ов, объём, процесс),
  закрытие одного/всех, скрывается в настройках (и тогда не опрашивает ядро).
- Учёт трафика по дням (`daily-traffic.json`), сброс сессии при новом подключении.

**Прочее**
- Трей: статус + таймер, подключить/отключить, последние 3 сервера, открыть, выход; иконка следует теме.
- «Авто» (failover) — чип в заголовке строго по центру, на одной вертикали с кнопкой подключения:
  быстрое включение/выключение.
- Иконка приложения — глянцевый зелёный шар на чёрном скруглённом квадрате (Windows `.ico` + PNG,
  прозрачные углы; на Android adaptive icon — шар чуть крупнее, 54 dp на чёрном фоне; legacy-mipmap'ы
  со скруглённой плиткой; трей — шар без плитки, светлее/темнее под тему панели). Тот же шар — в шапке
  и на сплэше (`DetentMark`).
- **Настройки по разделам:** корневой экран → Подключение (режим прокси/TUN, kill switch,
  авто-переподключение, авто-переключение, инспектор) · Маршрутизация (4 режима с описаниями, активные
  правила, приложения) · Внешний вид (тема, акцент, расположение кнопки, язык) · Приложение (автозапуск,
  трей; только ПК) · Данные и диагностика (экспорт/импорт, журнал, папка данных, сброс) · О программе
  (версии, обновления, GitHub, лицензия MIT).
- Тема: авто/тёмная/светлая; язык: система/RU/EN (полные словари, без «сырых» ключей).
- `Space` — подключить/отключить, `1/2/3` — вкладки, `Esc` — назад.
- Экспорт/импорт резервной копии (JSON), сброс настроек.
- Автозапуск при входе в систему (свёрнуто в трей), «сворачивать в трей при закрытии».
- Один экземпляр приложения.

## Архитектура

```
electron/
  main.ts           Electron main: app:// протокол + CSP, окно (titleBarOverlay), трей, IPC, power-события
  preload.ts        contextBridge → window.detent (узкий типизированный мост)
  controller.ts     AppController: команды UI, подписки, импорт, настройки, события
  core/
    ports.ts        порты (Clock/CorePort/NetworkPort/EngineHost), TUNING, порядок кандидатов
    engine.ts       TunnelEngine — единственный источник правды о состоянии туннеля
  singbox/
    config.ts       buildConfig() → конфиг sing-box 1.14.9 + описание правил для UI
    clash.ts        Clash API клиент (delay, selector, connections, WS /traffic)
    keepalive.ts    keep-alive пинг (SOCKS5+TLS к gstatic, 3 HTTP-запроса по одному соединению)
    core.ts         CoreManager: процесс sing-box, готовность, логи (core.log в папке данных),
                    системный прокси, fallback rule-set'ов и TUN без strict_route, keep-alive пинг
    traffic.ts      TrafficCollector: история 5 мин, сессия/сегодня/дни
  net/
    sysproxy.ts     реестр WinINET: снимок/включение/восстановление/маркер/восстановление после краха
    monitor.ts      ConnectivityMonitor: физический интерфейс + TCP/DNS-пробы
  profiles/
    links.ts        парсеры ссылок/файлов → ServerProfile (sing-box outbound)
    subscription.ts HTTP-загрузка подписки, заголовки, метаданные
    service.ts      слияние подписок, dedupe, стабильные id
  data/store.ts     DataStore: detent.json (sanitize, атомарная запись), identity (userId/hwid)
shared/types.ts     контракт main ↔ renderer (настройки, снимок, команды, события)
src/                React-приложение (без бизнес-логики: только отрисовка снимка + команды)
  state/store.ts    внешний стор на useSyncExternalStore, подписки на события моста
  components/       Icon (свой SVG-набор), controls (круглый/капсульный контрол, пинг, карточка, таб-бар), charts, overlays
  screens/          Home, Servers, AddServerSheet, Stats (+ Inspector), Settings (+ SettingsSections), Rules, Apps, Logs
  i18n/             ru.ts / en.ts, useI18n; mock/bridge.ts — демо-мост для браузерного превью
resources/bin/      sing-box.exe (v1.14.9), notify-wininet.exe, LICENSE-sing-box.txt
resources/icons/    icon.ico/png, tray-light/dark (генерация: scripts/make-icons.mjs)
electron-builder.yml конфигурация установщика Windows (NSIS, per-user, выбор папки, ярлыки)
android/
  app/              Android-приложение на Java: MainActivity (WebView + мост DetentNative),
                    DetentVpnService (VpnService + libbox CommandServer + PlatformInterface),
                    ProbeRunner (keep-alive пинг через прокси: SOCKS5+TLS к gstatic через
                    локальные mixed-inbound'ы probe-ядра, по одному на сервер),
                    AndroidNet (интерфейсы + монитор нижележащей сети), AndroidDnsTransport
                    (системный резолвер для local-DNS sing-box), LibboxInit, res/, AndroidManifest.xml
  web/              Android-обёртка того же React-UI: index.html, src/main.tsx (монтирует src/App.tsx
                    и стили), src/bridge.ts (реализация window.detent поверх DetentNative, переиспользует
                    electron/profiles/*.ts и electron/singbox/config.ts), android.css (esbuild → app.js/app.css)
  libs/libbox.aar   sing-box v1.14.9, собранный gomobile (arm64-v8a + armeabi-v7a)
  res/…             иконки лаунчера (генерация: scripts/make-icons.mjs)
  README.md         как собрать: toolchain, libbox.aar, APK, подпись
tests/unit/         vitest: engine (31), config против настоящего sing-box check (6), links (32),
                    monitor (2), subscription (10), service (4)
tests/e2e/          windows-real.e2e.mjs — сквозной сценарий на настоящем приложении (dev и установленный exe)
tests/android/      web-mock.e2e.mjs — Android-сборка (тот же React-UI + bridge.ts) в Chrome с mock-мостом
scripts/            build-main.mjs, make-icons.mjs, build-android.mjs, shots.mjs
```

Поток данных: `UI → window.detent.command(cmd) → IPC → AppController → TunnelEngine / CoreManager →`
`TunnelSnapshot / PingState / TrafficState → IPC-события → store → экран`. Renderer не знает, как
устроен sing-box, и не хранит собственного состояния подключения.

### Состояния движка

`disconnected → connecting → connected → (degraded) → switching → connected`
плюс `waiting-network` (нет интернета), `reconnecting` (перезапуск ядра), `disconnecting`, `failed`.

- Каждая асинхронная операция несёт токен поколения `op`; устаревшие результаты (пробы, проверки,
  поиск) отбрасываются и не могут «воскресить» старый сервер.
- Все таймеры (health, поиск, backoff, пауза failover, простой probe-ядра) отменяются при смене операции.

### Конфиг sing-box (генерируется в `%APPDATA%\Detent`)

- `outbounds`: selector `proxy` (все видимые серверы + `direct`) и сами серверы; WireGuard — в `endpoints`.
- `route`: sniff → hijack-dns → private/local → (rule-set'ы smart/rules) → final `proxy`;
  `auto_detect_interface`, `default_domain_resolver: dns-local`, `find_process` в режиме туннеля.
- `inbounds`: `mixed 127.0.0.1:<port>` (системный прокси) или `tun` (172.19.0.1/30, auto_route, strict_route).
- `experimental.clash_api` на случайном порту со случайным секретом (только loopback).

### Файлы данных

`%APPDATA%\Detent\` (Electron `userData`): `detent.json` — настройки, подписки, серверы, identity;
`sing-box.run.json` / `sing-box.probe.json` — конфиги; `cache.db` — кеш rule-set'ов и выбранного
outbound (после старта ядра селектор всегда явно выставляется в сохранённый сервер);
`win-sysproxy.json` — маркер активного системного прокси (для восстановления после краха);
`daily-traffic.json` — расход по дням.

## Проверка

- `npm test` — 85 юнит-тестов (6 файлов), включая прогон сгенерированных конфигов через настоящий
  `resources/bin/sing-box.exe check` и сценарии движка на фейковых часах: лифт/электричка
  (сеть пропала → сервер не меняется → вернулась → проверяем текущий), мигающий сервер,
  dwell, бюджет переключений, поиск без живых кандидатов, скрытие активного сервера,
  ручное переключение, падение ядра, пинг-веер. Отдельные наборы покрывают регрессии из
  состязательного ревью: парсеры ссылок (REALITY у trojan, WireGuard `.conf` с защитой от
  prototype pollution, hysteria2 `mport`, Clash-плагины), редиректы подписок (гигиена
  HWID/UA-заголовков на чужом origin, лимит тела и редиректов), слияние профилей без дублей,
  ранжирование сетевых интерфейсов и гонки движка (выбор сервера офлайн, выключение failover
  посреди проверки кандидата, краш ядра во время паузы failover, прерывание пинг-веера).
- `npm run test:e2e` — сквозной сценарий на настоящем приложении (нужен доступ в интернет;
  системный прокси на время теста переключается на локальный порт и в конце гарантированно
  возвращается к исходному снимку). Сценарий описан в шапке `tests/e2e/windows-real.e2e.mjs`:
  добавление подписки через форму → пинг-веер → подключение → реальный трафик и инспектор →
  убийство активного сервера → авто-переключение с проверкой порядка снимков и DOM →
  зелёный акцент/капсула/светлая тема/EN → ручное переключение → failover OFF/ON →
  оба сервера мертвы (никто никуда не прыгает) → возврат того же сервера → отключение →
  восстановление реестра → выбор другого сервера офлайн и подключение (кеш селектора
  sing-box не перебивает выбор) → выход и повторный запуск с сохранёнными данными.
  Сценарий проверяет и центровку чипа «Авто» над кнопкой подключения, и отсутствие точки на
  окантовке кольца, и что зелёный — цвет по умолчанию (старый `greenAccent: false` мигрирует в
  `accentColor: 'mono'` и даёт инверсию).
- `DETENT_E2E_EXE=…\Detent.exe npm run test:e2e` — тот же сценарий против **установленной**
  сборки из `Detent-Setup-*.exe` (проверяет asar-пути, `resources/bin/sing-box.exe`, preload, `app://`).
- **Обновления**: «Настройки → О программе → Проверить обновления» (и тихая проверка при старте на ПК) —
  GitHub Releases репозитория `doctorBax/detent` (`electron/controller.ts` `checkUpdate`/`installUpdate`,
  `android/web/src/bridge.ts`). На ПК инсталлятор скачивается и запускается в тихом режиме (`/S`), на Android
  открывается ссылка на APK. Плитка Quick Settings на Android (`DetentTileService`) показывает состояние VPN
  и переключает подключение.
- `npm run test:android` — Android-интерфейс (тот же бандл, что лежит в APK) в Chrome с mock-мостом:
  форма подписки (HTTP-политика, заголовки Detent + HWID, `profile-title`/quota), ссылки, ping-веер,
  конфиг туннеля для libbox (tun inbound без `interface_name`, `find_process: false`, selector),
  переключение сервера на лету, сохранение состояния, кнопка «Назад», направленные анимации вкладок,
  сохранность формы при потоке результатов пинга, отсутствие прыжка карточки при отключении,
  наполненные настройки (правила, переключатели, язык, сброс). Сами Android-конфиги
  (smart/all × tunnel/probe) дополнительно проходят `sing-box check`.

## Ограничения и что дальше

- **Android** (см. [android/README.md](android/README.md)): APK собран под `arm64-v8a` и
  `armeabi-v7a`, подписан собственным ключом (`android/keystore/detent.jks`, пароль `detent123` —
  не для Google Play). **Интерфейс Android — тот же React-код, что на ПК (1:1)**: WebView грузит
  `src/App.tsx` со всеми экранами и стилями, а `android/web/src/bridge.ts` реализует для него
  контракт `window.detent` поверх `DetentNative` (VPN, probe, HTTP, буфер обмена). Скрыты только
  неприменимые на телефоне элементы: режим системного прокси (всегда TUN), автозапуск/трей и
  вкладка «Файл» при добавлении сервера; меню строки/подписки открываются кнопкой ⋮. Пинг —
  keep-alive через прокси сервера как в Happ (SOCKS5+TLS к gstatic, 3 запроса по одному
  соединению, лучший ≈1 RTT через туннель), а не прямой TCP-connect и не холодный URL-test;
  инспектор соединений через Clash
  API, авто-переключение (health-check), темы, RU/EN, экспорт/импорт JSON через буфер обмена,
  правила, журнал, графики трафика; VPN — настоящий sing-box (`libbox`) через VpnService. Отличия:
  упрощённый failover без полного автомата ПК, журнал без stderr ядра. Проверено статически
  (`apksigner verify`, `zipalign -c`, badging, dexdump, mock-тест UI+bridge, `sing-box check` для
  конфигов); на физическом устройстве прогон в окружении сборки недоступен (нет
  устройства/эмулятора).
- **TUN на Windows** реализован в конфиге и проверен `sing-box check`, но в e2e не запускался под администратором.
- **Подпись Windows-установщика**: код-сертификата нет, поэтому SmartScreen может показать предупреждение
  «Неизвестный издатель» — установка продолжается через «Подробнее → Выполнить в любом случае».
  Автообновление проверяет GitHub Releases `doctorBax/detent` (нужен публичный релиз с ассетом
  `Detent-Setup-*.exe` / `Detent-android-*.apk`).
- **Зашифрованный формат подписок Happ** не реализован (поддерживаются обычные + спуфинг заголовков
  и HWID, как в Chumpy); QR-импорт на десктопе не нужен.
- Профили/сценарии маршрутизации (несколько наборов правил) сознательно не делались — не входили в v1.
