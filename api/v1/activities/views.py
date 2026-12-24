from datetime import timedelta

from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from rest_framework.viewsets import ModelViewSet

from api.v1.filters import apply_text_search, filter_ids
from api.v1.activities.serializers import ActivitySerializer
from crm.models import Activity
from crm.models.activity import ActivityType, TaskStatus


class ActivityViewSet(ModelViewSet):
    serializer_class = ActivitySerializer

    def get_queryset(self):
        queryset = Activity.objects.select_related(
            "lead", "deal", "client", "contact", "created_by", "task_type", "task_type__category", "communication_channel", "related_touch"
        ).order_by("-created_at", "-id")
        type_code = self.request.query_params.get("type")
        exclude_type = self.request.query_params.get("exclude_type")
        is_done = self.request.query_params.get("is_done")
        status = self.request.query_params.get("status")
        queryset = filter_ids(queryset, self.request.query_params, client="client_id", deal="deal_id", lead="lead_id", task_category="task_type__category_id")
        search_query = self.request.query_params.get("q")
        bucket = self.request.query_params.get("due_bucket")
        if bucket:
            now = timezone.now()
            midnight = timezone.localtime(now).replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)
            conditions = {
                "today": Q(due_at__gte=now, due_at__lt=midnight),
                "overdue": Q(due_at__lt=now),
                "undated": Q(due_at__isnull=True),
            }
            if bucket not in conditions:
                raise ValidationError({"due_bucket": "Неизвестный срок."})
            queryset = queryset.filter(conditions[bucket], type=ActivityType.TASK,
                                       status__in=[TaskStatus.TODO, TaskStatus.IN_PROGRESS])
        if type_code:
            queryset = queryset.filter(type=type_code)
        if exclude_type:
            queryset = queryset.exclude(type=exclude_type)
        if status:
            queryset = queryset.filter(status=status)
        if is_done in {"true", "false"}:
            if type_code == ActivityType.TASK or exclude_type == ActivityType.TASK:
                if is_done == "true":
                    queryset = queryset.filter(status=TaskStatus.DONE)
                else:
                    queryset = queryset.filter(status__in=[TaskStatus.TODO, TaskStatus.IN_PROGRESS])
            else:
                queryset = queryset.filter(
                    Q(
                        type=ActivityType.TASK,
                        status__in=[TaskStatus.DONE] if is_done == "true" else [TaskStatus.TODO, TaskStatus.IN_PROGRESS],
                    )
                    | ~Q(type=ActivityType.TASK)
                )
        queryset = apply_text_search(queryset, search_query, ["subject", "description", "client__name", "deal__title", "task_type__name"])
        return queryset

    def perform_create(self, serializer):
        user = self.request.user if self.request.user.is_authenticated else None
        serializer.save(created_by=serializer.validated_data.get("created_by") or user)
