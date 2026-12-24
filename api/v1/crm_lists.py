"""List-only CRM presentation filters. Detail lookups never inherit UI filters."""
from django.db.models import Case, Count, Exists, F, OuterRef, Q, Value, When
from rest_framework.exceptions import ValidationError

from crm.models import Deal


def labels(field, values):
    return {name: Q(**{field: code}) for name, code in values.items()}


def prepare_list(queryset, params):
    model = queryset.model.__name__
    stats = {}
    groups = {}
    status_field = None
    status_labels = {}
    if model == "Deal":
        status_field = "stage__name"
        failed = Q(stage__code__in=["failed", "lost"])
        done = Q(is_won=True) | Q(stage__is_final=True) | Q(closed_at__isnull=False) | Q(stage__code="won")
        new = Q(stage__code="primary_contact")
        groups = {"done": done & ~failed, "new": new & ~done, "progress": ~(failed | done | new)}
        status_labels = {"Выиграна": Q(is_won=True)}
        rank = Case(When(failed, then=Value(2)), When(done, then=Value(1)), default=Value(0))
        queryset = queryset.order_by(rank, "open_tasks_count", F("close_date").asc(nulls_last=True), "-id")
    elif model == "Lead":
        status_field = "status__name"
        done = Q(status__code__in=["converted", "archived", "done", "lost", "unqualified", "spam"])
        progress = Q(status__code__in=["in_progress", "qualified", "attempting_contact", "progress"])
        groups = {"done": done, "progress": progress, "new": ~(done | progress)}
        rank = Case(*[When(status__code=code, then=Value(i))
                      for i, code in enumerate(("lost", "converted", "spam"), 1)], default=Value(0))
        queryset = queryset.order_by(rank, "-created_at", "-id")
    elif model == "Activity":
        status_labels = labels("status", {"Новая": "todo", "В работе": "in_progress",
                                         "Выполнено": "done", "Отменено": "canceled"})
        active = Q(status__in=["todo", "in_progress"])
        groups = {"new": Q(status="todo"), "progress": Q(status="in_progress"), "done": ~active}
        queryset = queryset.order_by(Case(When(active, then=Value(0)), default=Value(1)),
                                     F("due_at").asc(nulls_last=True), "-id")
    elif model == "Client":
        status_labels = labels("is_active", {"Активный": True, "Неактивный": False})
        active = Deal.objects.filter(client_id=OuterRef("pk"), is_won=False, closed_at=None).exclude(
            stage__is_final=True).exclude(stage__code__in=["failed", "lost", "won"])
        queryset = queryset.annotate(has_open_deal=Exists(active)).order_by("-has_open_deal", "name", "id")
        groups = {"active": Q(is_active=True), "in_progress": Q(has_open_deal=True)}
    elif model == "Contact":
        status_labels = labels("is_primary", {"Основной": True, "Активный": False})
    elif model == "Touch":
        status_labels = labels("direction", {"Входящее": "incoming", "Исходящее": "outgoing"})
    else:
        return queryset, None

    if groups and not params.get("page"):
        stats = queryset.aggregate(total=Count("pk"), **{
            key: Count("pk", filter=condition) for key, condition in groups.items()
        })
    selected = params.getlist("status_label")
    if selected:
        condition = Q(pk__in=[])
        if status_field:
            condition |= Q(**{status_field + "__in": selected})
        for label in selected:
            if label in status_labels:
                condition |= status_labels[label]
        queryset = queryset.filter(condition)
    quick = params.get("quick")
    if quick:
        if quick not in groups:
            raise ValidationError({"quick": "Неизвестный фильтр."})
        queryset = queryset.filter(groups[quick])
    return queryset, stats
