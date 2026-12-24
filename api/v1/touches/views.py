from rest_framework.viewsets import ModelViewSet

from api.v1.filters import apply_text_search, filter_ids
from api.v1.touches.serializers import TouchSerializer
from crm.models import Touch


class TouchViewSet(ModelViewSet):
    serializer_class = TouchSerializer

    def get_queryset(self):
        queryset = Touch.objects.select_related(
            "channel", "owner", "lead", "lead__client", "deal", "deal__client", "client", "contact", "contact__client", "task"
        ).prefetch_related(
            "deal_documents",
            "client_documents",
        ).order_by("-happened_at", "-id")
        queryset = filter_ids(queryset, self.request.query_params, client="client_id", deal="deal_id", lead="lead_id", contact="contact_id", task="task_id")
        search_query = self.request.query_params.get("q")
        queryset = apply_text_search(queryset, search_query, ["summary", "next_step", "client__name", "deal__title", "lead__title", "task__subject"])
        return queryset
