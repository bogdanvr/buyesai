from django.conf import settings
import requests
from requests import RequestException
import logging


logger = logging.getLogger(__name__)


def relay_form_to_telegram(form_type, payload, *, delivery_id, delivered_chat_ids=()):
    """Send through the FastAPI host; keep delivery retries in Django's outbox."""
    base_url = str(getattr(settings, "TELEGRAM_RELAY_URL", "") or "").strip().rstrip("/")
    secret = str(getattr(settings, "TELEGRAM_RELAY_SECRET", "") or "").strip()
    failure = {"sent": 0, "total": 0, "delivered_chat_ids": []}
    if not base_url or not secret:
        return {**failure, "errors": ["telegram_relay_not_configured"]}
    try:
        response = requests.post(
            base_url + "/forms",
            headers={"Authorization": "Bearer " + secret},
            json={
                "delivery_id": str(delivery_id),
                "form_type": form_type,
                "payload": payload,
                "delivered_chat_ids": list(delivered_chat_ids),
            },
            timeout=(3, 40),
            allow_redirects=False,
        )
        data = response.json()
        if response.status_code == 200 and isinstance(data, dict):
            delivered = data.get("delivered_chat_ids")
            if isinstance(delivered, list) and delivered and all(isinstance(value, str) for value in delivered):
                return {
                    "sent": len(delivered), "total": int(data.get("total") or len(delivered)),
                    "errors": [], "delivered_chat_ids": delivered,
                }
        detail = str(data.get("detail") or "invalid_response") if isinstance(data, dict) else "invalid_response"
        detail = detail.replace(secret, "[redacted]")[:300]
        return {**failure, "errors": [f"relay_http_{response.status_code}:{detail}"]}
    except (RequestException, ValueError) as exc:
        # Do not persist exception strings or headers containing credentials.
        logger.warning("Form relay request failed: %s", type(exc).__name__)
        return {**failure, "errors": [f"relay_{type(exc).__name__}"]}


def get_client_ip(request):
    xff = request.META.get("HTTP_X_FORWARDED_FOR")
    if xff:
        return xff.split(",")[0].strip()
    return request.META.get("REMOTE_ADDR")


def _normalize_chat_id(value, assume_group=False):
    chat_id = str(value or "").strip()
    if not chat_id:
        return ""
    if chat_id.startswith("@"):
        return chat_id
    if assume_group and chat_id.isdigit() and chat_id.startswith("100"):
        return f"-{chat_id}"
    return chat_id


def _get_telegram_chat_ids():
    chat_candidates = [
        (_normalize_chat_id(getattr(settings, "TELEGRAM_CHAT_CHANNEL", ""), assume_group=True), True),
        (_normalize_chat_id(getattr(settings, "TELEGRAM_SUPER_GROUP", ""), assume_group=True), True),
        (_normalize_chat_id(getattr(settings, "TELEGRAM_CHAT_ID", ""), assume_group=False), False),
    ]
    chat_ids = []
    for value, _ in chat_candidates:
        chat_id = str(value or "").strip()
        if chat_id and chat_id not in chat_ids:
            chat_ids.append(chat_id)
    return chat_ids


def _flatten_payload(payload):
    if not isinstance(payload, dict):
        return []
    lines = []
    priority_keys = ("name", "phone", "email", "company", "company_inn", "message", "comment")
    keys = list(priority_keys) + [key for key in payload if key not in priority_keys]
    for key in keys:
        value = payload.get(key)
        if value in (None, "", [], {}):
            continue
        if key in {"company_data", "history", "company_okveds"}:
            continue
        key_label = str(key).replace("_", " ").strip().capitalize()
        if isinstance(value, dict):
            chunks = []
            for nested_key, nested_value in value.items():
                if nested_value in (None, "", [], {}):
                    continue
                nested_label = str(nested_key).replace("_", " ").strip()
                chunks.append(f"{nested_label}: {nested_value}")
            if not chunks:
                continue
            value_text = ", ".join(chunks)
        else:
            value_text = str(value)
        lines.append(f"{key_label}: {value_text}")
    return lines


def send_form_to_telegram(form_type, payload, *, delivered_chat_ids=()):
    telegram_token = str(getattr(settings, "BOT_TOKEN", "") or "").strip()
    chat_ids = _get_telegram_chat_ids()
    if not telegram_token or not chat_ids:
        return {"sent": 0, "total": len(chat_ids), "errors": ["telegram_not_configured"], "delivered_chat_ids": []}

    url = f"https://api.telegram.org/bot{telegram_token}/sendMessage"
    payload_lines = _flatten_payload(payload)
    form_type_value = str(form_type or "unknown")
    text_lines = ["Новая заявка", f"Форма: {form_type_value}"]
    if payload_lines:
        text_lines.extend(payload_lines)
    text = "\n".join(text_lines)
    # Leave room below Telegram's 4096-character limit, including emoji pairs.
    encoded_text = text.encode("utf-16-le")
    if len(encoded_text) > 8000:
        text = encoded_text[:7800].decode("utf-16-le", errors="ignore")
        text += "\n…Полная заявка сохранена на сайте."

    sent = 0
    errors = []
    delivered = []
    for chat_id in chat_ids:
        if chat_id in delivered_chat_ids:
            continue
        params = {"chat_id": chat_id, "text": text}
        try:
            response = requests.post(url, json=params, timeout=(3, 5))
            try:
                resp_data = response.json()
            except ValueError:
                resp_data = {}
            if response.ok and isinstance(resp_data, dict) and resp_data.get("ok") is True:
                sent += 1
                delivered.append(chat_id)
            else:
                detail = str(resp_data.get("description") or "invalid_telegram_response") if isinstance(resp_data, dict) else "invalid_telegram_response"
                detail = detail.replace(telegram_token, "[redacted]")
                detail = (detail or "").replace("\n", " ").strip()[:300]
                errors.append(f"{chat_id}:{response.status_code}:{detail}")
                logger.warning(
                    "Telegram send failed. chat_id=%s status=%s detail=%s",
                    chat_id,
                    response.status_code,
                    detail,
                )
        except RequestException as exc:
            # Request exceptions can contain the bot token in the request URL.
            error_text = type(exc).__name__
            errors.append(f"{chat_id}:{error_text}")
            logger.warning("Telegram request failed. chat_id=%s error=%s", chat_id, error_text)

    return {"sent": sent, "total": len(chat_ids), "errors": errors, "delivered_chat_ids": delivered}


def send_telegram(name, phone, message, subject):
    payload = {
        "subject": subject,
        "name": name,
        "phone": phone,
        "message": message,
    }
    return send_form_to_telegram("legacy", payload)
