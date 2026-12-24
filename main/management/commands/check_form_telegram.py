import requests
from django.conf import settings
from django.core.management.base import BaseCommand

from main.models import FormSubmission


class Command(BaseCommand):
    help = 'Проверяет FastAPI relay без отправки сообщений в Telegram.'

    def handle(self, *args, **options):
        base_url = str(getattr(settings, 'TELEGRAM_RELAY_URL', '') or '').strip().rstrip('/')
        secret = str(getattr(settings, 'TELEGRAM_RELAY_SECRET', '') or '').strip()
        self.stdout.write(f"relay_configured={bool(base_url and secret)}")
        self.stdout.write(f"pending_submissions={FormSubmission.objects.filter(telegram_pending=True).count()}")
        for submission in FormSubmission.objects.exclude(telegram_errors='').order_by('-pk')[:5]:
            error = submission.telegram_errors
            if secret:
                error = error.replace(secret, '[redacted]')
            self.stdout.write(f'submission={submission.pk} attempts={submission.telegram_attempts} error={error}')
        if not base_url or not secret:
            self.stderr.write('Укажите TELEGRAM_RELAY_URL и TELEGRAM_RELAY_SECRET.')
            return
        try:
            response = requests.get(base_url + '/health', headers={'Authorization': 'Bearer ' + secret}, timeout=(3, 5), allow_redirects=False)
            data = response.json()
            self.stdout.write(f'relay: HTTP {response.status_code}')
            if response.status_code == 200 and isinstance(data, dict):
                for key in ('telegram_configured', 'redis_ok', 'history_worker_online', 'history_pending', 'history_failed'):
                    self.stdout.write(f'{key}={data.get(key)}')
            else:
                self.stderr.write('FastAPI relay недоступен; проверьте секрет, адрес и журнал сервиса чата.')
        except (requests.RequestException, ValueError) as exc:
            self.stderr.write(f'relay: {type(exc).__name__}')
