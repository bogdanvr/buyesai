# Консультант chat.buyes.pro на отдельном сервере

Сайт и чат работают на разных серверах:

`браузер → wss://chat.buyes.pro/ws/chat → Nginx сервера чата → 127.0.0.1:8001`.

DNS-запись `chat` должна указывать на публичный IP сервера чата. Команды Nginx
и Certbot ниже выполнять именно на этом сервере. Перенести туда файл
`chat.buyes.pro.conf` из этой директории; другие доменные конфиги сохранить.

## Uvicorn

Проверить, что приложение слушает порт 8001:

```bash
sudo ss -ltnp 'sport = :8001'
```

В существующем systemd-unit чата строка запуска может выглядеть так:

```ini
WorkingDirectory=/home/bogdan/chat
ExecStart=/home/bogdan/chat/env/bin/uvicorn app.main:app --host 127.0.0.1 --port 8001
```

Сохранить остальные параметры сервиса и его окружение. После изменения unit-файла
нужны `systemctl daemon-reload` и перезапуск именно сервиса чата. Его фактическое
имя зависит от установки. Ссылка на [настройки Uvicorn](https://uvicorn.dev/settings/).

## Отдельный домен Nginx

Найти уже подключённую конфигурацию поддомена:

```bash
sudo grep -RnsE 'server_name[^;]*chat\.buyes\.pro' /etc/nginx/sites-enabled /etc/nginx/conf.d
```

Если она существует, изменить её, используя `location /` из шаблона и `map`
в контексте `http`. Удалить из этого виртуального хоста перенаправление на
`buyes.kz`, сохранив работающие конфиги самого `buyes.kz`. Для поддомена не должно
быть дублирующихся `server_name` на одном порту. Если HTTPS уже настроен,
сохранить TLS-настройки и выпустить подходящий сертификат через Certbot.

Если отдельного конфига ещё нет, из каталога с перенесённым файлом выполнить:

```bash
sudo install -m 0644 chat.buyes.pro.conf /etc/nginx/sites-available/chat.buyes.pro.conf
sudo ln -s /etc/nginx/sites-available/chat.buyes.pro.conf /etc/nginx/sites-enabled/chat.buyes.pro.conf
sudo nginx -t && sudo systemctl reload nginx
```

Шаблон сначала включает HTTP, чтобы не ссылаться на отсутствующий сертификат.
Заголовки `Upgrade` и `Connection` передаются явно, как требует
[проксирование WebSocket в Nginx](https://nginx.org/en/docs/http/websocket.html).
`proxy_pass` сохраняет путь `/ws/chat` и query-параметр JWT.

## Сертификат и HTTPS

После настройки HTTP-конфига и DNS выпустить сертификат:

```bash
sudo certbot --nginx --redirect -d chat.buyes.pro
sudo nginx -t && sudo systemctl reload nginx
sudo certbot renew --dry-run
```

Certbot должен быть установлен с плагином Nginx; если он установлен через snap,
полный путь — `/snap/bin/certbot`. См. [инструкцию Certbot для Nginx](https://certbot.eff.org/instructions?ws=nginx&os=snap).
После выпуска не заменять конфиг исходным HTTP-шаблоном.

## Связь с сайтом

На сервере сайта в окружении Django:

```dotenv
CHAT_WS_URL=wss://chat.buyes.pro/ws/chat
CHAT_WS_JWT_SECRET=существующий_общий_секрет
```

`CHAT_WS_JWT_SECRET` должен совпадать с ключом проверки JWT в приложении
`/home/bogdan/chat`. Название переменной в самом чат-приложении нужно сверить
с его настройками; исходников этого приложения в данном репозитории нет.
Сервис должен разрешать Origin `https://buyes.pro`, если он проверяет Origin.

Если окружение сайта менялось, из каталога сайта пересоздать только веб-контейнер:

```bash
docker compose up -d --no-deps --force-recreate web
```

## Проверка

```bash
curl -I http://chat.buyes.pro/ws/chat
curl -i https://chat.buyes.pro/ws/chat
```

HTTP перенаправляет на **тот же** домен по HTTPS; HTTPS проходит проверку
сертификата и не перенаправляет на `buyes.kz`. Обычный GET не выполняет WebSocket
handshake: 404/405 на этом пути ещё не подтверждает сбой WebSocket.

Обновить страницу сайта и открыть DevTools → Network → WS. При отправке сообщения
должен появиться запрос к `wss://chat.buyes.pro/ws/chat?...` со статусом
**101 Switching Protocols**. URL содержит JWT: при передаче диагностики скрыть
значение параметра `token`.

Если вместо 101 получен 502, проверить процесс на порту 8001 и error.log Nginx.
Если соединение отклоняется с 403, проверить журнал чат-сервиса, общий ключ JWT,
время обоих серверов и разрешённый Origin.

Если соединение устанавливается, но ответ не приходит, см.
[патч ограничений ожидания для сервиса чата](../chat/README.md).
