<p align="center">
  <img src="docs/banner.png" alt="Detent — VPN-клиент для sing-box" width="100%">
</p>

<h1 align="center">Detent</h1>
<p align="center">VPN-клиент для <b>sing-box</b> для Windows и Android</p>

---

## Скриншоты

| Главная · подключено | Главная · отключено | Серверы |
| :---: | :---: | :---: |
| ![Главная, подключено](docs/screenshots/home-connected.png) | ![Главная, отключено](docs/screenshots/home-idle.png) | ![Серверы](docs/screenshots/servers.png) |

| Добавить сервер | Статистика | Настройки |
| :---: | :---: | :---: |
| ![Добавить сервер](docs/screenshots/add-subscription.png) | ![Статистика](docs/screenshots/stats.png) | ![Настройки](docs/screenshots/settings.png) |

## Возможности

- **Один интерфейс на ПК и Android.** Windows: Electron + React + TypeScript. Android: WebView с тем же React-интерфейсом и встроенный `libbox` (VpnService).
- **Ядро — `sing-box v1.14.9`.** Режимы TUN и системного прокси на Windows; на Android всегда TUN.
- **Профили.** Подписки по URL с автообновлением, ссылки `vless://`, `vmess://`, `trojan://`, `ss://`, `hysteria2://`, `tuic://`, `wireguard://`, импорт JSON sing-box, YAML Clash и текстовых списков.
- **Маршрутизация.** Умный режим (RU-домены и RU-IP напрямую, реклама в блок, остальное в туннель), весь трафик, по правилам с переключателями, из правил подписки. Правила по приложениям на Windows.
- **Стабильность.** Авто-переключение при недоступности сервера, авто-переподключение при смене сети, ожидание сети без смены сервера, kill switch.
- **Главная.** Круглая кнопка-шар или глянцевая кнопка-капсула снизу, таймер сессии, пинг, карточка сервера, выбор акцента из шести цветов.
- **Статистика.** Скорость, график за 5 минут, трафик за сессию, сегодня и 7 дней, список активных соединений через Clash API.
- **Android.** Постоянное уведомление с именем выбранного сервера и кнопкой «Подключить» / «Отключить», плитка Quick Settings, резервная копия через буфер обмена.
- **Оформление.** Тёмная, светлая и системная темы, RU/EN, трей Windows, плавные переходы и поддержка уменьшения движения.

## Скачать

Готовые сборки — в [GitHub Releases](https://github.com/doctorBax/detent/releases/latest):

| Платформа | Файл |
| --- | --- |
| Windows (x64) | `Detent-Setup-0.1.5.exe` |
| Android (arm64-v8a, armeabi-v7a) | `Detent-android-0.1.5.apk` |

- Установщик Windows не подписан сертификатом: SmartScreen может показать предупреждение — выберите «Подробнее → Выполнить в любом случае».
- APK подписан собственным ключом и не публикуется в Google Play. При установке разрешите установку из неизвестных источников.

## Сборка

Нужен Node.js 24+.

```powershell
npm install
npm start          # собрать и запустить Electron
npm run build      # main + renderer
npm run dist:win   # установщик Windows → release/Detent-Setup-<версия>.exe
npm run dist:android  # APK → release/Detent-android-<версия>.apk (нужны JDK 17 и Android SDK, см. android/README.md)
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

## Android

- Интерфейс — тот же React-код, что и на Windows; нативный мост `android/web/src/bridge.ts` работает поверх `DetentNative`.
- VPN работает через `VpnService` и `libbox` из `sing-box v1.14.9`.
- В уведомлении отображается выбранный сервер и доступно действие «Подключить» / «Отключить».
- На Android 13+ при первом запуске запрашивается разрешение на уведомления.
- IPv6 внутри туннеля отклоняется, DNS работает в режиме IPv4-only — сайты не зависают на IPv4-only VPN-серверах.
- Подробности сборки, ключей и ограничений: [android/README.md](android/README.md).

## Документация

- [DESIGN.md](DESIGN.md) — дизайн-система, анимации и правила оформления.
- [android/README.md](android/README.md) — сборка Android-приложения, libbox и подпись APK.

## Лицензия

MIT
