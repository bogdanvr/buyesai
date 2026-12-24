from rest_framework.pagination import PageNumberPagination


class StandardResultsSetPagination(PageNumberPagination):
    page_size = 20
    page_size_query_param = "page_size"
    max_page_size = 100

    def paginate_queryset(self, queryset, request, view=None):
        self.crm_stats = None
        if request.query_params.get("ordering") == "crm" and getattr(view, "action", "") == "list":
            from api.v1.crm_lists import prepare_list
            queryset, self.crm_stats = prepare_list(queryset, request.query_params)
        return super().paginate_queryset(queryset, request, view)

    def get_paginated_response(self, data):
        response = super().get_paginated_response(data)
        if self.crm_stats:
            response.data["stats"] = self.crm_stats
        return response
