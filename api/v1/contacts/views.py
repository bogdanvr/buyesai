from rest_framework.viewsets import ModelViewSet

from api.v1.contacts.serializers import ContactSerializer
from api.v1.filters import apply_text_search, filter_ids
from crm.models import Contact


class ContactViewSet(ModelViewSet):
    serializer_class = ContactSerializer

    def get_queryset(self):
        queryset = Contact.objects.select_related("client").order_by("-created_at", "-id")
        is_primary = self.request.query_params.get("is_primary")
        queryset = filter_ids(queryset, self.request.query_params, client="client_id")
        search_query = self.request.query_params.get("q")
        if is_primary in {"true", "false"}:
            queryset = queryset.filter(is_primary=is_primary == "true")
        queryset = apply_text_search(
            queryset,
            search_query,
            ["first_name", "last_name", "phone", "email", "position", "client__name"],
        )
        return queryset
