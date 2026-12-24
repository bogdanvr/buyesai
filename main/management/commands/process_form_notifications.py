import signal
import time

from django.core.management.base import BaseCommand, CommandError
from django.db import close_old_connections

from main.form_notifications import process_form_telegram_queue


class Command(BaseCommand):
    help = "Отправляет сохранённые заявки сайта в Telegram с повторными попытками."

    def add_arguments(self, parser):
        parser.add_argument("--limit", type=int, default=10)
        parser.add_argument("--loop", action="store_true")
        parser.add_argument("--interval", type=float, default=5)

    def handle(self, *args, **options):
        if options["limit"] < 1 or options["interval"] <= 0:
            raise CommandError("limit и interval должны быть положительными")
        running = True

        def stop(signum, frame):
            nonlocal running
            running = False

        previous_handlers = {}
        if options["loop"]:
            for signum in (signal.SIGTERM, signal.SIGINT):
                previous_handlers[signum] = signal.signal(signum, stop)
        try:
            while running:
                close_old_connections()
                result = process_form_telegram_queue(limit=options["limit"])
                if result["processed"] or not options["loop"]:
                    self.stdout.write(" ".join(f"{key}={value}" for key, value in result.items()))
                if not options["loop"]:
                    break
                if running:
                    time.sleep(options["interval"])
        finally:
            for signum, handler in previous_handlers.items():
                signal.signal(signum, handler)
