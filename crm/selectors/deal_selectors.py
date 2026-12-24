from django.db.models import Count, Q, QuerySet, Sum

from crm.models import Deal
from crm.models.activity import ActivityType, TaskStatus


def list_deals() -> QuerySet[Deal]:
    return Deal.objects.select_related("client", "lead", "stage", "owner", "source").annotate(
        open_tasks_count=Count("activities", filter=Q(
            activities__type=ActivityType.TASK,
            activities__status__in=[TaskStatus.TODO, TaskStatus.IN_PROGRESS],
        )),
    ).order_by("-created_at", "-id")


def deals_pipeline_summary() -> list[dict]:
    queryset = (
        list_deals()
        .values("stage__name", "stage__code")
        .annotate(total=Count("id"), amount=Sum("amount"))
        .order_by("stage__name")
    )
    return list(queryset)
