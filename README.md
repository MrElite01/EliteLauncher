# EliteLauncher

[![Version](https://img.shields.io/github/v/release/MrElite01/EliteLauncher?include_prereleases&label=version&color=e0a000)](https://github.com/MrElite01/EliteLauncher/releases)
[![License](https://img.shields.io/github/license/MrElite01/EliteLauncher?color=22c55e)](https://github.com/MrElite01/EliteLauncher/blob/main/LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows-0078d4)](https://github.com/MrElite01/EliteLauncher/releases)
[![Tauri](https://img.shields.io/badge/Tauri-2-24c8db?logo=tauri&logoColor=white)](https://tauri.app/)

**Удобный лаунчер Minecraft с поддержкой скинов Ely.by.**

EliteLauncher — компактный Prism-подобный лаунчер для Windows: установка версий и модлоадеров, Modrinth, несколько сборок в одной версии, умный Drag & Drop и автоматические обновления через GitHub.

> Текущая версия: **0.4.0-beta**

## Возможности

### Умный Drag & Drop

Перетащите `.jar`, `.zip` или целую папку прямо на карточку версии:

- лаунчер сам определяет мод, шейдер, текстурпак или сборку;
- проверяет загрузчик, версию Minecraft, `pack_format` и наличие Iris;
- показывает несовместимые файлы отдельными группами;
- ненужный файл можно убрать значком мусорки и установить всё остальное;
- папки с модами распознаются как сборки и раскладываются по `.minecraft`.

### 6 тем оформления

**Elite**, **Prism Dark**, **Light**, **Coffee**, **Amethyst** и **Minecraft**. Тема применяется мгновенно и сохраняется между запусками.

### Скины Ely.by

Поддержка скинов Ely.by через официальный authlib-патч: скины работают в одиночной игре и на серверах. Патч не затрагивает остальную авторизацию и обновляется автоматически при смене версии authlib.

### Смена сборок

Несколько сборок могут жить в одной версии Minecraft. Лаунчер:

- хранит общие библиотеки между сборками;
- не ломает одну сборку при отключении другой;
- позволяет включать и выключать сборки без переустановки;
- аккуратно удаляет только файлы выбранной сборки.

### Minecraft и модлоадеры

- Vanilla, Fabric, Quilt, Forge и NeoForge;
- список версий загрузчика под выбранную версию Minecraft;
- автоматическая установка Java (Temurin) нужной мажорной версии;
- загрузка клиента, библиотек и ресурсов с проверкой SHA1;
- официальное зеркало Mojang и **BMCLAPI**;
- восстановление повреждённых или отсутствующих файлов при запуске.

### Modrinth

Поиск и установка модов, шейдеров и ресурсов прямо из лаунчера. Проверка совместимости, обязательные зависимости, избранное и закреплённые моды на главном экране.

### Группы и порядок

Создавайте группы, перетаскивайте карточки и целые группы, меняйте ручной порядок — всё сохраняется в конфигурации версии.

### Автообновление

Лаунчер проверяет обновления на GitHub при запуске и раз в 24 часа. Если доступна новая версия, появляется окно с предложением скачать и установить обновление.

## Установка

1. Откройте [Releases](https://github.com/MrElite01/EliteLauncher/releases).
2. Скачайте `EliteLauncher_0.4.0-beta_x64-setup.exe`.
3. Запустите установщик и выберите папку установки (и язык интерфейса).
4. Запустите **EliteLauncher** с рабочего стола или из меню «Пуск».

Установка не требует прав администратора. Лаунчер можно установить и для текущего пользователя. Если ранее была установлена Electron-версия, установщик сам перенесёт её в прежнюю папку и удалит старые файлы; настройки, аккаунты и версии сохранятся.

## Запуск из исходников

Требования: **Node.js 20.19+**, npm, **Rust** (stable) и компоненты сборки MSVC. На Windows 10/11 WebView2 уже установлен; установщик умеет доустановить его при необходимости.

```bash
npm install
npm run dev
```

Сборка production-версии и установщика Windows:

```bash
npm run build:win
```

Готовый установщик появится в `src-tauri\target\release\bundle\nsis\EliteLauncher_0.4.0-beta_x64-setup.exe`, а собранный `EliteLauncher.exe` — в `src-tauri\target\release\`. Отдельные шаги сборки: `npm run build:web` (интерфейс), `npm run build:backend` (бэкенд и runtime-ресурсы), `npm run build` (typecheck + web + backend).

Установщик поддерживает тихую установку: `EliteLauncher_0.4.0-beta_x64-setup.exe /S /D=D:\EliteLauncher` (параметр `/D=` должен идти последним).

### Подпись Windows-сборки

Windows SmartScreen и антивирусы доверяют только подписанным файлам. Tauri подписывает установщик и `EliteLauncher.exe` сертификатом Code Signing (EKU `1.3.6.1.5.5.7.3.3`) через настройки `bundle.windows` в `src-tauri/tauri.conf.json` (`certificateThumbprint`, `digestAlgorithm`, `timestampUrl` или `signCommand`). Без сертификата сборка остаётся неподписанной: при первом скачивании SmartScreen может показать предупреждение «Неизвестный издатель», а некоторые антивирусы — ложное срабатывание. Самоподписанный сертификат эту проблему не решает — нужен сертификат публичного удостоверяющего центра (или Azure Trusted Signing).

Для open-source сборок в GitHub Actions предусмотрена бесплатная подпись через SignPath Foundation: workflow [`.github/workflows/build.yml`](.github/workflows/build.yml) собирает установщик, загружает его как artifact и отправляет запрос на подпись в SignPath (когда в настройках репозитория заданы `SIGNPATH_*`). Условия описаны в разделе [Политика подписи кода](#политика-подписи-кода-code-signing-policy).

Проверки:

```bash
npm run typecheck
npm run lint
npm run format:check
```

## Политика подписи кода (Code signing policy)

Бесплатная подпись кода предоставлена [SignPath.io](https://about.signpath.io), сертификат выдан [SignPath Foundation](https://signpath.org).

- **Авторы и ревьюеры:** [MrElite01](https://github.com/MrElite01) (владелец репозитория)
- **Утверждающие подписи (Approvers):** [MrElite01](https://github.com/MrElite01) (владелец репозитория)
- **Политика конфиденциальности:** лаунчер не передаёт данные третьим лицам, кроме запросов, необходимых для работы и инициированных пользователем: загрузка файлов Minecraft с Mojang/BMCLAPI, моды и ресурсы с Modrinth и CurseForge, скины Ely.by и проверка обновлений на GitHub. Настройки, аккаунты и установленные версии хранятся локально на компьютере пользователя.

## Технологии

- **Tauri 2** (Rust) + **React 18** + **TypeScript**
- **Node.js sidecar** для бэкенда (загрузка Minecraft, моды, аккаунты)
- **WebView2** для интерфейса
- **Tailwind CSS** для оформления
- **Zustand** для состояния
- Собственное JSON-хранилище настроек и встроенный автообновлятор через GitHub Releases
- **Modrinth API** для каталога модов
- **BMCLAPI / Mojang** для загрузки Minecraft

## Данные приложения

- Настройки: `%APPDATA%\EliteLauncher\config.json`
- Версии: `%APPDATA%\EliteLauncher\instances`
- Аккаунты: `%APPDATA%\EliteLauncher\accounts.json`
- Скины: `%APPDATA%\EliteLauncher\skins`
- Java: `%APPDATA%\EliteLauncher\java`
- Логи: `%APPDATA%\EliteLauncher\logs\launcher.log` и `%APPDATA%\EliteLauncher\logs\backend.log`

## Статус

Проект находится в стадии **beta**. Сообщения об ошибках и предложения приветствуются в [Issues](https://github.com/MrElite01/EliteLauncher/issues).

## Лицензия

[MIT](LICENSE)
