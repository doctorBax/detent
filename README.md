<p align="center">
  <img src="docs/banner.png" alt="Dizo — VPN-клиент для sing-box" width="100%">
</p>

<h1 align="center">Dizo</h1>
<p align="center">VPN-клиент для <b>sing-box</b> для Windows, macOS и Android</p>

---

## Скриншоты

| Главная · подключено | Главная · отключено | Серверы |
| :---: | :---: | :---: |
| ![Главная, подключено](docs/screenshots/home-connected.png) | ![Главная, отключено](docs/screenshots/home-idle.png) | ![Серверы](docs/screenshots/servers.png) |

| Добавить сервер | Статистика | Настройки |
| :---: | :---: | :---: |
| ![Добавить сервер](docs/screenshots/add-subscription.png) | ![Статистика](docs/screenshots/stats.png) | ![Настройки](docs/screenshots/settings.png) |

## Возможности

- **Один интерфейс на ПК и Android.** Windows и macOS: Electron + React + TypeScript. Android: WebView с тем же React-интерфейсом и встроенный `libbox` (VpnService).
- **Ядро — `sing-box v1.14.9`.** Режимы TUN и системного прокси на Windows; на macOS — системный прокси (TUN появится позже); на Android всегда TUN.
- **Профили.** Подписки по URL с автообновлением, ссылки `vless://`, `vmess://`, `trojan://`, `ss://`, `hysteria2://`, `tuic://`, `wireguard://`, импорт JSON sing-box, YAML Clash и текстовых списков.
- **Маршрутизация.** Умный режим (RU-домены и RU-IP напрямую, реклама в блок, остальное в туннель), весь трафик, по правилам с переключателями, из правил подписки. Правила по приложениям на Windows.
- **Стабильность.** Авто-переключение при недоступности сервера, авто-переподключение при смене сети, ожидание сети без смены сервера, kill switch.
- **Главная.** Круглая кнопка-шар или глянцевая кнопка-капсула снизу, таймер сессии, пинг, карточка сервера, выбор акцента из шести цветов.
- **Статистика.** Скорость, график за 5 минут, трафик за сессию, сегодня и 7 дней, список активных соединений через Clash API.
- **Android.** Постоянное уведомление с именем выбранного сервера и кнопкой «Подключить» / «Отключить», плитка Quick Settings, резервная копия через буфер обмена.
- **Оформление.** Тёмная, светлая и системная темы, RU/EN, трей Windows, плавные переходы и поддержка уменьшения движения.
- **Отчёты об ошибках (по желанию).** Тумблер «Отправлять отчёты об ошибках» в настройках выключен по умолчанию; при включении ошибки отправляются по HTTPS на сервер аналитики без URL-путей/токенов и имён домашних папок.

## Скачать

Готовые сборки — в [GitHub Releases](https://github.com/doctorBax/dizo/releases/latest):

| Платформа | Файл |
| --- | --- |
| Windows (x64) | `Dizo-Setup-0.1.16.exe` |
| macOS (Apple Silicon / Intel) | `Dizo-<версия>-arm64.dmg` / `Dizo-<версия>-x64.dmg` — собираются workflow «Build macOS DMG» |
| Android (arm64-v8a, armeabi-v7a) | `Dizo-android-0.1.16.apk` |

- Установщик Windows не подписан сертификатом: SmartScreen может показать предупреждение — выберите «Подробнее → Выполнить в любом случае».
- DMG для macOS подписан ad-hoc (без Apple Developer ID): при первом запуске откройте «Системные настройки → Конфиденциальность и безопасность → Всё равно открыть» (или правый клик по Dizo → «Открыть»).
- APK подписан собственным ключом и не публикуется в Google Play. При установке разрешите установку из неизвестных источников.

## Сборка

Нужен Node.js 24+.

```powershell
npm install
npm start          # собрать и запустить Electron
npm run build      # main + renderer
npm run dist:win   # установщик Windows → release/Dizo-Setup-<версия>.exe
npm run dist:mac   # DMG для текущей архитектуры macOS → release/Dizo-<версия>-<arch>.dmg (только на Mac; скачивает sing-box под macOS)
npm run dist:mac:arm64  # Apple Silicon DMG
npm run dist:mac:x64    # Intel DMG
npm run dist:android  # APK → release/Dizo-android-<версия>.apk (нужны JDK 17 и Android SDK, см. android/README.md)
npm test           # юнит-тесты
npm run test:android  # UI и мост Android в Chrome с mock-мостом
npm run typecheck
```

Полезные команды для разработки:

| Команда | Назначение |
| --- | --- |
| `npm start` | Сборка и запуск приложения |
| `npm run dev:web` | Превью интерфейса в браузере: `http://localhost:5199` (mock-мост, без ядра) |
| `npm run shots` | Скриншоты состояний интерфейса (нужен запущенный `dev:web`) |
| `npm run test:e2e` | E2E на настоящем Electron + sing-box + локальных серверах |
| `npm run icons` | Пересборка иконок приложения, трея и Android |

## macOS

- Тот же Electron-интерфейс, анимации, трей в строке меню и все функции (подписки, Xray-балансеры, маршрутизация, статистика, обновления).
- Подключение работает в режиме системного прокси: при включении Dizo выставляет HTTP/HTTPS/SOCKS-прокси на `127.0.0.1:<порт>` через `networksetup` и восстанавливает прежние настройки при отключении/выходе. macOS может запросить пароль администратора.
- TUN-режим на macOS пока не реализован (в настройках он скрыт, приложение всегда использует системный прокси).
- Сборка DMG — `npm run dist:mac:arm64` / `dist:mac:x64` на Mac или через GitHub Actions workflow [`.github/workflows/build-macos.yml`](.github/workflows/build-macos.yml) (результат — артефакт `Dizo-macos-<arch>`).
- Без Apple Developer ID приложение подписано ad-hoc: первый запуск — через «Всё равно открыть» в настройках безопасности.

## Android

- Интерфейс — тот же React-код, что и на Windows; нативный мост `android/web/src/bridge.ts` работает поверх `DizoNative`.
- VPN работает через `VpnService` и `libbox` из `sing-box v1.14.9`.
- В уведомлении отображается выбранный сервер и доступно действие «Подключить» / «Отключить».
- На Android 13+ при первом запуске запрашивается разрешение на уведомления.
- IPv6 внутри туннеля отклоняется, DNS работает в режиме IPv4-only — сайты не зависают на IPv4-only VPN-серверах.
- Подробности сборки, ключей и ограничений: [android/README.md](android/README.md).

## Сайт

Статический сайт Dizo (RU + EN: лендинг, документация, история изменений, политика приватности) лежит в [`site/`](site/) и публикуется на GitHub Pages workflow «Deploy site to GitHub Pages»:

- https://doctorbax.github.io/dizo/ — русская версия
- https://doctorbax.github.io/dizo/en/ — English

```powershell
npm run site:build     # собрать site/dist
npm run site:serve     # превью на http://localhost:8099/
npm run site:shots     # обновить скриншоты из запущенного npm run dev:web
npm run site:releases  # обновить данные релизов из GitHub
```

Сборка подтягивает последний релиз и ссылки на ассеты из `site/content/releases.json` (workflow обновляет файл перед сборкой, в том числе при выходе нового релиза). Скриншоты снимаются в тёмной и светлой темах; телефонные — в разрешении iPhone 18 Pro (1206×2622) в рамке из открытой библиотеки [screenflow](https://github.com/marvinhuelsmann/screenflow) (MIT, файл лицензии — `site/assets/frames/LICENSE-screenflow.txt`).

## Документация

- [DESIGN.md](DESIGN.md) — дизайн-система, анимации и правила оформления.
- [android/README.md](android/README.md) — сборка Android-приложения, libbox и подпись APK.

## Лицензия

MIT
