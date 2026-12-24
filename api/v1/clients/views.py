from collections import Counter

from django.db.models import Q
from rest_framework.viewsets import ModelViewSet

from api.v1.filters import apply_text_search
from api.v1.clients.serializers import ClientSerializer
from crm.models import Activity, Deal
from crm.selectors.client_selectors import list_clients


class ClientViewSet(ModelViewSet):
    serializer_class = ClientSerializer

    def paginate_queryset(self, queryset):
        page = super().paginate_queryset(queryset)
        if not page or self.request.query_params.get("ordering") != "crm":
            return page
        ids = [row.pk for row in page]
        deals = Deal.objects.filter(client_id__in=ids, is_won=False, closed_at=None).exclude(
            stage__is_final=True
        ).exclude(stage__code__in=["failed", "lost", "won"])
        deal_counts = Counter(deals.values_list("client_id", flat=True))
        tasks = Activity.objects.filter(
            Q(client_id__in=ids) | Q(deal__client_id__in=ids),
            type="task", status__in=["todo", "in_progress"],
        )
        task_counts = Counter()
        for client, related in tasks.values_list("client_id", "deal__client_id"):
            task_counts.update({client, related})
        for row in page:
            row.open_deals_count = deal_counts[row.pk]
            row.open_tasks_count = task_counts[row.pk]
        return page

    def get_queryset(self):
        queryset = list_clients()
        is_active = self.request.query_params.get("is_active")
        search_query = self.request.query_params.get("q")
        company_type = str(self.request.query_params.get("company_type") or "").strip()
        if is_active in {"true", "false"}:
            queryset = queryset.filter(is_active=is_active == "true")
        if company_type:
            queryset = queryset.filter(company_type=company_type)
        queryset = apply_text_search(
            queryset,
            search_query,
            ["name", "legal_name", "inn", "phone", "email", "address", "industry", "okved"],
        )
        return queryset
