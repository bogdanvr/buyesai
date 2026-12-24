from django.db import connections
from django.db.models import Q
from rest_framework.exceptions import ValidationError


def apply_text_search(queryset, search_query: str, fields: list[str]):
    query = (search_query or "").strip()
    if not query:
        return queryset
    condition = Q()
    sqlite = connections[queryset.db].vendor == "sqlite"
    if sqlite and not query.isascii():
        # SQLite LIKE does not fold Cyrillic. Escape all input before using Django's REGEXP.
        from re import escape
        lookup, query = "iregex", escape(query)
    else:
        lookup = "icontains"
    for field in fields:
        condition |= Q(**{f"{field}__{lookup}": query})
    return queryset.filter(condition)


def filter_ids(queryset, params, **fields):
    for param, field in fields.items():
        values = [value for value in params.getlist(param) if value]
        if any(not v.isascii() or not v.isdecimal() or len(v) > 18 or int(v) < 1 for v in values):
            raise ValidationError({param: "Ожидается положительный идентификатор."})
        if values:
            queryset = queryset.filter(**{field + "__in": values})
    return queryset
