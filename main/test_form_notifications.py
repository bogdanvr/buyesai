from datetime import timedelta
from io import StringIO
from unittest.mock import Mock, patch

import requests
from django.core.management import call_command
from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone

from main.form_notifications import MAX_ATTEMPTS, process_form_telegram_queue
from main.models import FormSubmission
from main.services import send_form_to_telegram, relay_form_to_telegram


TELEGRAM_SETTINGS = {
    "BOT_TOKEN": "test-secret-token",
    "TELEGRAM_CHAT_ID": "123",
    "TELEGRAM_CHAT_CHANNEL": "",
    "TELEGRAM_SUPER_GROUP": "",
    "TELEGRAM_RELAY_URL": "https://chat.test/api/telegram",
    "TELEGRAM_RELAY_SECRET": "relay-test-secret",
}


def telegram_response(*, ok=True, status=200, description=""):
    return Mock(ok=status < 400, status_code=status, json=Mock(return_value={"ok": ok, "description": description}))


def relay_response():
    return Mock(status_code=200, json=Mock(return_value={"sent": 1, "total": 1, "errors": [], "delivered_chat_ids": ["123"]}))


@override_settings(**TELEGRAM_SETTINGS)
class FormTelegramServiceTests(SimpleTestCase):
    @patch("main.services.requests.post")
    def test_long_message_uses_json_body_with_contact_first(self, post):
        post.return_value = telegram_response()
        result = send_form_to_telegram("hero", {
            "history": [{"event": "page_view"}] * 1000,
            "message": "<текст>😀" * 2000,
            "phone": "+79990000000",
        })

        kwargs = post.call_args.kwargs
        text = kwargs["json"]["text"]
        self.assertNotIn("params", kwargs)
        self.assertNotIn("parse_mode", kwargs["json"])
        self.assertIn("+79990000000", text)
        self.assertNotIn("page_view", text)
        self.assertLessEqual(len(text.encode("utf-16-le")) // 2, 4096)
        self.assertEqual(result["delivered_chat_ids"], ["123"])

    @override_settings(TELEGRAM_CHAT_CHANNEL="123", TELEGRAM_SUPER_GROUP="456")
    @patch("main.services.requests.post")
    def test_deduplicates_chats_and_skips_previous_deliveries(self, post):
        post.return_value = telegram_response()
        result = send_form_to_telegram("hero", {}, delivered_chat_ids=["123"])

        post.assert_called_once()
        self.assertEqual(post.call_args.kwargs["json"]["chat_id"], "456")
        self.assertEqual(result["total"], 2)
        self.assertEqual(result["delivered_chat_ids"], ["456"])

    @patch("main.services.requests.post")
    def test_api_rejection_keeps_description(self, post):
        post.return_value = telegram_response(ok=False, status=403, description="Forbidden: bot was blocked")
        with self.assertLogs("main.services", level="WARNING"):
            result = send_form_to_telegram("hero", {})
        self.assertEqual(result["sent"], 0)
        self.assertIn("403:Forbidden: bot was blocked", result["errors"][0])

    @patch("main.services.requests.post")
    def test_timeout_does_not_expose_bot_token(self, post):
        post.side_effect = requests.ReadTimeout("https://api.telegram.org/bottest-secret-token/sendMessage")
        with self.assertLogs("main.services", level="WARNING") as logs:
            result = send_form_to_telegram("hero", {})
        self.assertEqual(result["errors"], ["123:ReadTimeout"])
        self.assertNotIn("test-secret-token", str(result) + str(logs.output))

    @patch("main.services.requests.post")
    def test_http_200_without_api_success_is_not_delivery(self, post):
        post.return_value = telegram_response(ok=False, description="Rejected")
        with self.assertLogs("main.services", level="WARNING"):
            result = send_form_to_telegram("hero", {})
        self.assertEqual(result["sent"], 0)
        self.assertTrue(result["errors"])

    @override_settings(BOT_TOKEN="")
    @patch("main.services.requests.post")
    def test_missing_token_is_reported_without_http_request(self, post):
        result = send_form_to_telegram("hero", {})
        self.assertEqual(result["errors"], ["telegram_not_configured"])
        post.assert_not_called()


@override_settings(**TELEGRAM_SETTINGS)
class FormTelegramQueueTests(TestCase):
    def setUp(self):
        self.submission = FormSubmission.objects.create(
            form_type="hero", phone="+79990000000", payload={"phone": "+79990000000"}, telegram_pending=True
        )

    @patch("main.services.requests.post")
    def test_worker_delivers_once_and_updates_submission(self, post):
        post.return_value = relay_response()
        result = process_form_telegram_queue()
        self.submission.refresh_from_db()

        self.assertEqual(result["sent"], 1)
        self.assertTrue(self.submission.telegram_sent)
        self.assertFalse(self.submission.telegram_pending)
        self.assertEqual(self.submission.telegram_sent_count, 1)
        self.assertEqual(self.submission.telegram_attempts, 1)
        self.assertIsNone(self.submission.telegram_next_attempt_at)
        self.assertEqual(process_form_telegram_queue()["processed"], 0)
        post.assert_called_once()

    @patch("main.services.requests.post")
    def test_relay_failure_retries_with_same_delivery_id(self, post):
        post.side_effect = [Mock(status_code=503, json=Mock(return_value={"detail": "redis_unavailable"})), relay_response()]
        self.assertEqual(process_form_telegram_queue()["retry"], 1)
        self.submission.refresh_from_db()
        self.assertTrue(self.submission.telegram_pending)
        self.assertIn("relay_http_503", self.submission.telegram_errors)
        self.assertEqual(process_form_telegram_queue()["processed"], 0)
        FormSubmission.objects.filter(pk=self.submission.pk).update(telegram_next_attempt_at=timezone.now() - timedelta(seconds=1))
        self.assertEqual(process_form_telegram_queue()["sent"], 1)
        self.assertEqual(post.call_args_list[0].kwargs["json"]["delivery_id"], post.call_args_list[1].kwargs["json"]["delivery_id"])
        self.assertTrue(post.call_args.kwargs["json"]["delivery_id"].endswith(f":{self.submission.pk}"))

    @patch("main.services.requests.post")
    def test_network_failure_is_saved_for_retry(self, post):
        post.side_effect = requests.ConnectTimeout("contains test-secret-token")
        with self.assertLogs("main.services", level="WARNING"):
            self.assertEqual(process_form_telegram_queue()["retry"], 1)
        self.submission.refresh_from_db()
        self.assertEqual(self.submission.telegram_errors, "relay_ConnectTimeout")
        self.assertFalse(self.submission.telegram_sent)
        self.assertTrue(self.submission.telegram_pending)

    @patch("main.services.requests.post")
    def test_exhausted_retries_remain_visible_for_manual_retry(self, post):
        post.return_value = Mock(status_code=401, json=Mock(return_value={"detail": "Unauthorized"}))
        FormSubmission.objects.filter(pk=self.submission.pk).update(telegram_attempts=MAX_ATTEMPTS - 1)
        self.assertEqual(process_form_telegram_queue()["failed"], 1)
        self.submission.refresh_from_db()
        self.assertFalse(self.submission.telegram_pending)
        self.assertEqual(self.submission.telegram_attempts, MAX_ATTEMPTS)
        self.assertIn("Unauthorized", self.submission.telegram_errors)

    @patch("main.form_notifications.send_form_to_telegram")
    def test_old_submissions_are_not_automatically_resent(self, send):
        FormSubmission.objects.filter(pk=self.submission.pk).update(telegram_pending=False)
        self.assertEqual(process_form_telegram_queue()["processed"], 0)
        send.assert_not_called()

    @patch("main.services.requests.post")
    def test_management_command_processes_the_queue(self, post):
        post.return_value = relay_response()
        output = StringIO()
        call_command("process_form_notifications", stdout=output)
        self.assertIn("processed=1 sent=1", output.getvalue())

    @patch("main.management.commands.check_form_telegram.requests.get")
    def test_diagnostic_checks_credentials_and_chats_without_sending(self, get):
        get.return_value = Mock(status_code=200, json=Mock(return_value={"telegram_configured": True, "redis_ok": True, "history_worker_online": True, "history_pending": 0, "history_failed": 0}))
        output = StringIO()
        with patch("main.services.requests.post") as post:
            call_command("check_form_telegram", stdout=output)
        self.assertEqual(get.call_count, 1)
        self.assertIn("relay: HTTP 200", output.getvalue())
        self.assertIn("history_worker_online=True", output.getvalue())
        self.assertNotIn("test-secret-token", output.getvalue())
        post.assert_not_called()


@override_settings(**TELEGRAM_SETTINGS)
class FormRelayTests(SimpleTestCase):
    @patch("main.services.requests.post")
    def test_relays_payload_with_service_auth_and_stable_identity(self, post):
        post.return_value = relay_response()
        result = relay_form_to_telegram("hero", {"phone": "+79990000000"}, delivery_id="buyes.pro:form:12")
        self.assertEqual(result["sent"], 1)
        self.assertEqual(post.call_args.args[0], "https://chat.test/api/telegram/forms")
        self.assertEqual(post.call_args.kwargs["headers"]["Authorization"], "Bearer relay-test-secret")
        self.assertFalse(post.call_args.kwargs["allow_redirects"])
        self.assertEqual(post.call_args.kwargs["json"]["delivery_id"], "buyes.pro:form:12")

    @override_settings(TELEGRAM_RELAY_SECRET="")
    @patch("main.services.requests.post")
    def test_missing_secret_never_falls_back_to_direct_telegram(self, post):
        result = relay_form_to_telegram("hero", {}, delivery_id="id")
        self.assertEqual(result["errors"], ["telegram_relay_not_configured"])
        post.assert_not_called()

    @patch("main.services.requests.post")
    def test_rejects_invalid_success_response(self, post):
        post.return_value = Mock(status_code=200, json=Mock(return_value={"ok": True}))
        self.assertEqual(relay_form_to_telegram("hero", {}, delivery_id="id")["sent"], 0)

    @patch("main.services.requests.post")
    def test_does_not_persist_relay_secret_in_provider_errors(self, post):
        post.return_value = Mock(status_code=502, json=Mock(return_value={"detail": "relay-test-secret"}))
        result = relay_form_to_telegram("hero", {}, delivery_id="id")
        self.assertNotIn("relay-test-secret", str(result))
