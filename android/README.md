# Detent для Android

APK-клиент Detent: **тот же интерфейс, что и в Windows-версии** (один и тот же React-код
`src/App.tsx` + те же стили и словари, 1:1), те же парсеры ссылок и генератор конфига sing-box и
настоящий **sing-box v1.14.9** внутри процесса — библиотека `libbox`, запущенная в `VpnService`.

Готовый файл: `release/Detent-android-<версия>.apk` (`arm64-v8a` + `armeabi-v7a`, ~40 МБ).

## Как устроено

```
WebView (assets/web: index.html, app.js, app.css, assets/*.ttf, flags/*.svg)
  │  app.js = esbuild(android/web/src/main.tsx)
  │    ├─ тот же UI, что на ПК: src/App.tsx, src/screens/*, src/components/*, src/styles/*
  │    └─ android/web/src/bridge.ts — реализация window.detent (DetentBridge) для Android
  │  window.DetentNative  ← @JavascriptInterface
  ▼
MainActivity (Java)
  ├─ httpFetch(id,url,headers,timeoutMs) / httpDelete(...) → HttpURLConnection
  │              (подписки без CORS и ручные редиректы; инспектор и health-check — GET/DELETE
  │               к Clash API 127.0.0.1 и gstatic)
  ├─ copyToClipboard / readClipboard → ClipboardManager (экспорт и импорт резервной копии)
  ├─ openUrl(url) → системный браузер; setTheme(dark) → цвет статус-/навбара и иконок
  ├─ vpnStart   → VpnService.prepare() → consent → DetentVpnService (foreground service)
  ├─ vpnStop / vpnStatus
  └─ probeStart → ProbeRunner: probe-ядро (CommandServer без tun) + по одному mixed-inbound
                  (127.0.0.1:41000+i) на сервер; каждый inbound правилом route.inbound → outbound
                  своего сервера; нативный SOCKS5+TLS клиент держит одно keep-alive соединение
                  до gstatic /generate_204 и меряет 3 запроса (лучший ≈1 RTT через прокси, как Happ)
DetentVpnService (VpnService + libbox CommandServerHandler + PlatformInterface)
  ├─ Libbox.setup() → CommandServer.start() → startOrReloadService(configJson)
  ├─ openTun(options) → VpnService.Builder.establish()  (tun 172.19.0.1/30, DNS 172.19.0.2/::2)
  ├─ autoDetectInterfaceControl(fd) → protect(fd)        (свои сокеты мимо туннеля)
  └─ AndroidNet / AndroidDnsTransport (общие для VPN и probe):
       ├─ getInterfaces()           → ConnectivityManager.getAllNetworks() + java.net.NetworkInterface
       ├─ Monitor                   → VPN-сервис находит нижележащую (не VPN) сеть через
       │                              registerBestMatchingNetworkCallback (API 31+) /
       │                              requestNetwork (28–30) / registerDefaultNetworkCallback (<28)
       │                              и синхронно отдаёт интерфейс в libbox до старта роутера
       └─ localDNSTransport()       → системный резолвер (DnsResolver на API 29+, Network.getAllByName
                                      ниже) вместо /etc/resolv.conf, которого на Android нет
```

- **Один UI на две платформы.** WebView монтирует тот же `src/App.tsx` (вкладки Главная /
  Статистика / Настройки, экран Серверов, шит добавления, меню, диалоги, правила, журнал, графики).
  Вся логика ядра, которая на ПК живёт в `electron/controller.ts` + `engine.ts`, на Android
  реализована в `android/web/src/bridge.ts` за тем же контрактом `DetentBridge` (bootstrap,
  command, onSnapshot / onPing / onTraffic / onData / onConnections / onPingProgress / onLogs).
  Из desktop-only элементов в UI скрыты только неприменимые на Android строки и разделы: режим
  «Системный прокси/TUN» (всегда TUN), раздел «Приложение» (автозапуск, сворачивать в трей), строка
  «Приложения» в маршрутизации и вкладка «Файл» в шите добавления (нет файлового пикера;
  ссылки/конфиг вставляются текстом). Настройки устроены одинаково с ПК — корневой экран с разделами
  «Подключение», «Маршрутизация», «Внешний вид» (включая палитру акцента), «Данные и диагностика»,
  «О программе».
  Меню строки и подписки на телефоне открываются кнопкой ⋮ (на ПК — правой кнопкой/по наведению).
- **Состояние** (серверы, подписки, настройки, identity, дневная статистика, порт/секрет Clash API)
  хранится в `localStorage` WebView под тем же ключом `detent.android.v1`; данные прошлой
  Android-версии мигрируют автоматически (`selectedId` → `lastServerId`).
- **Конфиг туннеля** собирает тот же `buildConfig()`: `tun` inbound (`auto_route`, `dns_mode: hijack`,
  `stack: mixed`, MTU 9000, исключены приватные подсети), selector `proxy`, `experimental.clash_api`
  на loopback со случайным секретом, `experimental.cache_file` в `filesDir/cache.db`. Для Android
  из конфига убираются `route.find_process` (нет `/proc`-lookup) и `interface_name` у tun (имя даёт
  система).
- **Ping (keep-alive через прокси, как в Happ)** — JS добавляет в probe-конфиг по одному
  `mixed`-inbound на сервер (`127.0.0.1:41000+i`) и правило `route.rules[i] =
  {inbound:[ka-i], action:'route', outbound: serverTag}`; `ProbeRunner` запускает probe-ядро
  (`CommandServer` без tun, сокеты защищены `autoDetectInterfaceControl → protectFd`) и параллельно
  для каждого сервера открывает SOCKS5-соединение через его inbound к `www.gstatic.com:443`,
  поднимает TLS (warm-up) и шлёт 3 HTTP/1.1 GET `/generate_204` по **одному и тому же**
  keep-alive соединению; в UI идёт лучший образец (≈1 RTT через туннель + путь прокси→цель,
  т.е. ~80 мс вместо 260 мс холодного URL-test). Прямой TCP-connect до `host:port` больше не
  используется: он шёл мимо туннеля и показывал фиктивные 1–2 мс. Подпись под значением пинга
  никогда не дублирует число.
- **Маршрутизация**: «Умный» (RU-домены и RU-IP напрямую, реклама в блок, остальное в туннель,
  rule-set'ы скачиваются через туннель), «Весь трафик», «По правилам» (с индивидуальными тумблерами
  RU-доменов, RU-IP, рекламы и QUIC; выключенное правило не попадает в конфиг, а при активном
  туннеле его смена перезапускает VPN) и «Из подписки». DNS: локальные имена — системный резолвер,
  остальное — DoH через туннель.
- **Подписки**: URL, название, пресет UA Detent/Happ/INCY/v2rayN/Clash/свой, HWID, разрешить HTTP,
  автообновление и интервал (часы; `profile-title`, `subscription-userinfo`,
  `profile-update-interval`); обновление по кнопке и автоматически при запуске/раз в 30 минут.
  Ссылки (`vless://`, `vmess://`, `trojan://`, `ss://`, `hysteria2://`, `tuic://`, `wireguard://`, …)
  и ручное добавление — как на ПК.
- **Авто-переподключение** — `ConnectivityManager` следит за сетью: при смене сети или неожиданном обрыве
  VPN (тумблер «Авто-переподключение») приложение перезапускает VPN (до 3 попыток). **Kill switch** —
  `VpnService.Builder.setBlocking(true)`. **Плитка Quick Settings** (`DetentTileService`) показывает статус
  и переключает VPN (через MainActivity/WebView). **Обновления** — проверка GitHub Releases и открытие APK.
- **Авто-переключение** — health-check через туннель (`gstatic.com/generate_204`, 5 с): 2 неудачи
  подряд при включённом тумблере → переключение на лучший по последнему пингу сервер (до 3 попыток,
  пауза 45 с), фазы `switching` / `connected`, событие и баннер «Авто-переключение: A → B», при
  пропаже сети — `waiting-network` без смены сервера.
- **Статистика** — «Обзор»: скорость, трафик за сессию/сегодня, история и 14 дней (считаются из
  Clash API `/connections`), события; «Соединения»: живые соединения, правила, объём, закрыть
  одно/все, опрос только при открытой вкладке.
- **Данные** — экспорт JSON-бэкапа в буфер обмена, импорт из буфера обмена (кнопка «Импорт из
  резервной копии»), сброс настроек, активные правила (`routePlan`), журнал приложения, папка данных.
- **Темы** — авто/тёмная/светлая (статус-бар и навбар перекрашиваются нативно), зелёный акцент,
  язык Система/RU/EN, расположение кнопки «Сверху»/«Снизу».
- **Кнопка «Назад»**: закрывает шит/диалог/меню → возвращает с экрана Серверов/Правил/Журнала →
  на вкладку Главная → выходит из приложения.

## Сборка

```powershell
cd C:\PROJECTS\detent
$env:JAVA_HOME = 'C:\PROJECTS\_tc\jdk\jdk-17.0.21.1+2'      # JDK 17
$env:ANDROID_HOME = 'C:\PROJECTS\_tc\android-sdk'           # SDK с build-tools;36.0.0 и platforms;android-36
npm run dist:android                                        # → release/Detent-android-0.1.2.apk
npm run test:android                                        # UI + bridge в Chrome с mock-мостом
```

`scripts/build-android.mjs` обходится без Gradle: `esbuild` (TSX + CSS + шрифты → `app.js`,
`app.css`, `assets/*.ttf`) → `aapt2 compile/link` → `javac` → `d8` → упаковка `classes.dex`,
`lib/*/libbox.so`, `assets/web/*` (с нормализованными `/` в путях — `aapt2 -A` на Windows пишет
обратные слэши) → `zipalign` → `apksigner` (v2+v3).

Подпись — собственный ключ `android/keystore/detent.jks` (alias `detent`, пароль `detent123`;
создаётся автоматически при первой сборке). Это не ключ для Google Play: для обновления APK
поверх старой версии нужен тот же keystore.

### libbox.aar

`android/libs/libbox.aar` собран из исходников sing-box v1.14.9:

```bash
# Go 1.26.x, JDK 17, Android NDK 28.0.13004108 (ANDROID_NDK_HOME)
go install github.com/sagernet/gomobile/cmd/gomobile@v0.1.13
go install github.com/sagernet/gomobile/cmd/gobind@v0.1.13
cd sing-box   # git clone --depth 1 --branch v1.14.9 https://github.com/SagerNet/sing-box
gomobile bind -v -o libbox.aar -target android/arm64,android/arm -androidapi 24 \
  -javapkg=io.nekohasekai -libname=box -trimpath -buildvcs=false \
  -ldflags "-checklinkname=0 -X github.com/sagernet/sing-box/constant.Version=1.14.9 -X runtime.godebugDefault=multipathtcp=0,tlssha1=1 -s -w -buildid=" \
  -tags "with_gvisor,with_quic,with_wireguard,with_utls,with_clash_api" ./experimental/libbox
```

`-checklinkname=0` обязателен (Go 1.26 иначе падает на `link: invalid reference to os.checkPidfdOnce`).

## Установка

- `adb install -r release/Detent-android-0.1.2.apk` или скопировать APK на телефон и открыть
  (разрешить установку из неизвестных источников).
- При первом подключении Android спросит разрешение на VPN — без него туннель не поднять.
- Минимальная версия — Android 7.0 (API 24); целевая — 34.

## Ограничения

- Авто-переключение на Android — упрощённая версия движка ПК (health-check + лучший по пингу,
  до 3 попыток, пауза 45 с) без полного анти-флап/dwell-автомата десктопа.
- На ПК недоступное на Android скрыто в UI: режим системного прокси (всегда TUN), «Сворачивать в
  трей», «Запускать при входе в систему», вкладка «Файл» в добавлении сервера (импорт — вставкой
  текста), выбор режима маршрутизации (используется «Умный»).
- Журнал — приложение/события моста; stderr-лог ядра libbox в UI не транслируется.
- «Разрешить HTTP» для подписки требует `usesCleartextTraffic=true` в манифесте (нужно также для
  Clash API на loopback).
- APK проверен статически (`apksigner verify`, `zipalign -c 4`, `aapt2 dump badging`, `dexdump`,
  mock-тест UI+bridge, `sing-box check` конфигов); на реальном устройстве/эмуляторе не запускался —
  в окружении сборки нет устройства.
