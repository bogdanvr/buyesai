"""Durable Telegram delivery for accepted website forms."""

import logging
from datetime import timedelta

from django.db import connection, transaction
from django.db.models import Q
from django.utils import timezone

from main.models import FormSubmission
from main.services import relay_form_to_telegram as send_form_to_telegram


logger = logging.getLogger(__name__)
MAX_ATTEMPTS = 10


def process_form_telegram_queue(*, limit=10):
    due = Q(telegram_next_attempt_at__isnull=True) | Q(telegram_next_attempt_at__lte=timezone.now())
    candidate_ids = list(
        FormSubmission.objects.filter(due, telegram_pending=True)
        .order_by("created_at", "pk")
        .values_list("pk", flat=True)[:limit]
    )
    totals = {"processed": 0, "sent": 0, "retry": 0, "failed": 0}
    for submission_id in candidate_ids:
        # PostgreSQL row locks prevent two workers from delivering the same job.
        # Keep the lock until the result is persisted, including partial delivery.
        with transaction.atomic():
            jobs = FormSubmission.objects.filter(due, pk=submission_id, telegram_pending=True)
            if connection.features.has_select_for_update_skip_locked:
                jobs = jobs.select_for_update(skip_locked=True)
            else:
                jobs = jobs.select_for_update()
            submission = jobs.first()
            if submission is None:
                continue
            try:
                result = send_form_to_telegram(
                    form_type=submission.form_type,
                    payload=submission.payload,
                    delivery_id=f"buyes.pro:form:{submission.pk}",
                    delivered_chat_ids=submission.telegram_delivered_chat_ids,
                )
            except Exception as exc:
                # Avoid logging HTTP URLs, which may contain credentials.
                logger.error("Form Telegram delivery failed. submission_id=%s error=%s", submission_id, type(exc).__name__)
                result = {"total": submission.telegram_total_targets, "errors": [f"unexpected_error:{type(exc).__name__}"]}

            delivered = set(submission.telegram_delivered_chat_ids)
            delivered.update(result.get("delivered_chat_ids") or [])
            submission.telegram_delivered_chat_ids = sorted(delivered)
            submission.telegram_sent = bool(delivered)
            submission.telegram_sent_count = len(delivered)
            submission.telegram_total_targets = int(result.get("total") or 0)
            submission.telegram_errors = "\n".join(result.get("errors") or [])
            submission.telegram_attempts += 1
            needs_retry = bool(submission.telegram_errors) or submission.telegram_total_targets == 0
            submission.telegram_pending = needs_retry and submission.telegram_attempts < MAX_ATTEMPTS
            submission.telegram_next_attempt_at = (
                timezone.now() + timedelta(seconds=min(60 * 2 ** (submission.telegram_attempts - 1), 3600))
                if submission.telegram_pending else None
            )
            submission.save(update_fields=[
                "telegram_delivered_chat_ids", "telegram_sent", "telegram_sent_count",
                "telegram_total_targets", "telegram_errors", "telegram_attempts",
                "telegram_pending", "telegram_next_attempt_at",
            ])
            totals["processed"] += 1
            if not needs_retry:
                totals["sent"] += 1
            elif submission.telegram_pending:
                totals["retry"] += 1
            else:
                totals["failed"] += 1
    return totals
