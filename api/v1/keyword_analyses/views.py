import csv
import io

from django.http import HttpResponse
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAdminUser
from rest_framework.response import Response
from rest_framework.throttling import UserRateThrottle

from crm.models import KeywordAnalysis
from crm.services.keyword_analysis import KeywordAnalysisError, KeywordInputSerializer, analyze_keywords


class KeywordAnalysisThrottle(UserRateThrottle):
    scope = "keyword_analysis"
    rate = "10/hour"


class KeywordAnalysisSerializer(serializers.ModelSerializer):
    class Meta:
        model = KeywordAnalysis
        fields = ("id", "seed", "inputs", "result", "created_at")
        read_only_fields = fields


class KeywordAnalysisListSerializer(serializers.ModelSerializer):
    summary = serializers.SerializerMethodField()

    class Meta:
        model = KeywordAnalysis
        fields = ("id", "seed", "summary", "created_at")

    def get_summary(self, obj):
        return obj.result.get("summary", {})


def csv_cell(value):
    if isinstance(value, (int, float)):
        return value
    text = str(value) if value is not None else ""
    if text.lstrip().startswith(("=", "+", "-", "@")) or text.startswith(("\t", "\r", "\n")):
        return "'" + text
    return text


class KeywordAnalysisViewSet(viewsets.GenericViewSet):
    permission_classes = (IsAdminUser,)
    serializer_class = KeywordAnalysisSerializer

    def get_queryset(self):
        return KeywordAnalysis.objects.filter(owner=self.request.user)

    def get_throttles(self):
        return [KeywordAnalysisThrottle()] if self.action == "create" else []

    def list(self, request):
        page = self.paginate_queryset(self.get_queryset().defer("inputs"))
        return self.get_paginated_response(KeywordAnalysisListSerializer(page, many=True).data)

    def retrieve(self, request, pk=None):
        return Response(self.get_serializer(self.get_object()).data)

    def create(self, request):
        validator = KeywordInputSerializer(data=request.data)
        validator.is_valid(raise_exception=True)
        inputs = dict(validator.validated_data)
        try:
            result = analyze_keywords(inputs)
        except KeywordAnalysisError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        analysis = KeywordAnalysis.objects.create(owner=request.user, seed=inputs["seed"], inputs=inputs, result=result)
        return Response(self.get_serializer(analysis).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["get"], url_path="export")
    def export(self, request, pk=None):
        analysis = self.get_object()
        kind = request.query_params.get("kind", "keywords")
        if kind not in ("keywords", "negatives"):
            return Response({"detail": "Допустимые виды экспорта: keywords, negatives."}, status=400)
        output = io.StringIO(newline="")
        writer = csv.writer(output, delimiter=";")
        if kind == "negatives":
            writer.writerow(["Минус-фраза (проверить соответствие перед загрузкой)"])
            writer.writerows([[csv_cell(phrase)] for phrase in analysis.result.get("negative_phrases", [])])
        else:
            fields = ("phrase", "intent", "source", "frequency", "service", "industry", "need", "score", "cpc", "break_even_cpc", "profit_per_click", "reason")
            writer.writerow(["Статус", "Запрос", "Намерение", "Источник", "Частотность Wordstat", "Услуга", "Отрасль", "Потребность", "Приоритет AI", "CPC", "CPC безубыточности", "Прибыль на клик (оценка)", "Обоснование"])
            for group, label in (("commercial", "Коммерческий"), ("excluded", "Исключён")):
                for row in analysis.result.get(group, []):
                    writer.writerow([label, *[csv_cell(row.get(field)) for field in fields]])
        response = HttpResponse("\ufeff" + output.getvalue(), content_type="text/csv; charset=utf-8")
        response["Content-Disposition"] = f'attachment; filename="semantics-{analysis.pk}-{kind}.csv"'
        return response
