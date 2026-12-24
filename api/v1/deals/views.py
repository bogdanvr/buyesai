from rest_framework.viewsets import ModelViewSet

from api.v1.filters import apply_text_search, filter_ids
from api.v1.deals.serializers import DealSerializer
from crm.selectors.deal_selectors import list_deals


class DealViewSet(ModelViewSet):
    serializer_class = DealSerializer

    def get_queryset(self):
        queryset = list_deals()
        stage_code = self.request.query_params.get("stage")
        is_won = self.request.query_params.get("is_won")
        queryset = filter_ids(queryset, self.request.query_params, client="client_id")
        search_query = self.request.query_params.get("q")

        if self.request.query_params.get("without_tasks") == "true":
            queryset = queryset.filter(open_tasks_count=0, closed_at=None, is_won=False).exclude(
                stage__is_final=True
            ).exclude(stage__code__in=DealSerializer.CLOSED_STAGE_CODES)
        if stage_code:
            queryset = queryset.filter(stage__code=stage_code)
        if is_won in {"true", "false"}:
            queryset = queryset.filter(is_won=is_won == "true")
        queryset = apply_text_search(queryset, search_query, ["title", "client__name", "stage__name"])
        return queryset
