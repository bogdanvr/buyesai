# Заявки сайта и история консультанта через FastAPI

Сервер сайта сохраняет заявку и создаёт лид. Фоновый `forms` передаёт её
FastAPI; только FastAPI выполняет отправку уведомления в Telegram.
История чата проходит через Redis и worker на том же сервере FastAPI.

Изменения FastAPI находятся в соседнем проекте `buyes_chat`; также подготовлен
переносимый `fastapi-telegram-relay.patch` по его текущим исходникам.

## 1. Обновить сервер чата

Перенести изменённые файлы `buyes_chat` в `/home/bogdan/chat` на сервере чата.
В существующий `.env` добавить **одинаковый на обоих серверах** секрет:

```dotenv
TELEGRAM_RELAY_SECRET=общий-длинный-случайный-секрет
BOT_TOKEN=ключ-бота
TELEGRAM_CHAT_CHANNEL=-100идентификатор-группы
REDIS_URL=redis://127.0.0.1:6379/0
```

Для генерации общего секрета: `python3 -c 'import secrets; print(secrets.token_urlsafe(48))'`.
Существующие JWT_SECRET, DATABASE_URL, OPENAI_API_KEY и OPENAI_MODEL сохранить.
Этот новый секрет используется только между Django и FastAPI, в браузер не попадает.

Заявки форм идут в общий чат группы. Для отдельной существующей темы можно задать
`TELEGRAM_FORM_THREAD_ID`. История идёт в темы диалогов: бот должен иметь право
управлять темами. Если группа без тем, установить `TELEGRAM_USE_TOPICS=false`.

Обновить зависимости и перезапустить существующий systemd-сервис FastAPI.
Если Telegram worker уже настроен, перезапустить его после обновления.
Если ещё нет, установить новый unit из проекта `buyes_chat`:

```bash
cd /home/bogdan/chat
env/bin/pip install -r requirements.txt
sudo install -m 0644 deploy/systemd/buyes-chat-telegram.service /etc/systemd/system/buyes-chat-telegram.service
sudo systemctl daemon-reload
sudo systemctl enable --now buyes-chat-telegram.service
sudo journalctl -u buyes-chat-telegram.service -n 50 --no-pager
```

При уже существующем worker использовать его unit вместо параллельного запуска
старой реализации и новой. Новая версия использует одну активную аренду Redis.
Redis должен быть настроен на сохранение данных; после 10 ошибок задача истории
остаётся в списке `telegram_history:failed`, а не удаляется.

## 2. Проксирование HTTP в Nginx сервера чата

Предоставленный ранее `chat.buyes.pro.conf` проксирует весь `location /`,
поэтому новый endpoint уже попадёт в FastAPI. Если настроен только `/ws/chat`,
добавить в существующий HTTPS server-блок `chat.buyes.pro`:

```nginx
location /api/telegram/ {
    proxy_pass http://127.0.0.1:8001;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 35s;
}
```

Проверить и применить: `sudo nginx -t && sudo systemctl reload nginx`.

## 3. Обновить сайт

На сервере Django в существующем `.env`:

```dotenv
TELEGRAM_RELAY_URL=https://chat.buyes.pro/api/telegram
TELEGRAM_RELAY_SECRET=тот-же-секрет-что-в-fastapi
```

Перенести изменения сайта и обновить контейнеры:

```bash
docker compose up -d --build
docker compose exec web python manage.py check_form_telegram
docker compose logs --tail=100 forms
```

Если менялось только окружение уже обновлённого приложения:

```bash
docker compose up -d --no-deps --force-recreate web forms
```

Диагностика должна показать HTTP 200, `telegram_configured=True`, `redis_ok=True`
и `history_worker_online=True`. Она не отправляет сообщений.

Проверить одну заявку из формы и один диалог консультанта. Ранее неотправленные
заявки можно выделить в админке сайта → «Отправки форм» →
«Повторить недоставленные уведомления Telegram».

## Повторы и результат

Для заявки сайта передаётся постоянный ID вида `buyes.pro:form:123`. FastAPI
помнит отправленные части семь дней; успешный повтор не создаёт дубль.
HTTP 200 возвращается после отправки всех частей; до него заявка остаётся
в очереди Django. Ожидание FastAPI ограничено 30 секундами. Сбой сервиса не
задерживает посетителя, поскольку HTTP-вызов выполняется в контейнере `forms`.

История защищена processing-очередью, восстановлением после перезапуска и
контрольными точками отправленных частей. При недоступном Redis в момент
добавления истории ошибка записывается в журнал; сообщения остаются в БД чата,
но автоматическое восстановление уведомлений из БД не реализовано.
При аварии после отправки Telegram и до записи подтверждения Redis возможен дубль.
