from types import SimpleNamespace
import json
from unittest.mock import Mock, patch

import requests
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import SimpleTestCase, override_settings
from django.urls import reverse
from rest_framework.test import APITestCase

from crm.models import KeywordAnalysis
from crm.services.keyword_analysis import (
    KeywordAnalysisError, KeywordInputSerializer, analyze_keywords, build_result,
    classify_queries, collect_wordstat,
)
from integrations.models import LlmProviderAccount
from integrations.services.llm_router import resolve_keyword_analysis_llm_target


def classification(phrase="заказать CRM для завода", **kwargs):
    return {"phrase": phrase, "intent": "purchase", "relevance": 5, "business_value": 5,
            "specificity": 5, "service": "Внедрение CRM", "industry": "Производство",
            "need": "Автоматизация продаж", "reason": "Поиск подрядчика для завода",
            "negative_phrase": "", "related_direction": "Интеграция CRM с ERP", **kwargs}


def valid_inputs(**kwargs):
    validator = KeywordInputSerializer(data={"seed": "CRM", **kwargs})
    validator.is_valid(raise_exception=True)
    return dict(validator.validated_data)


class KeywordScoringTests(SimpleTestCase):
    def test_filters_queries_builds_clusters_and_avoids_conflicting_negatives(self):
        classified = [classification(), classification("CRM своими руками", intent="education", negative_phrase="CRM"),
                      classification("CRM учебник", intent="education", negative_phrase="учебник"),
                      classification("заказать окна", intent="purchase", relevance=0)]
        rows = [{"phrase": item["phrase"], "source": "wordstat", "frequency": 100} for item in classified]
        result = build_result(valid_inputs(), rows, classified, {})
        self.assertEqual(result["summary"], {"total": 4, "commercial": 1, "excluded": 3})
        self.assertEqual(result["commercial"][0]["score"], 100)
        self.assertEqual(result["negative_conflicts"], ["CRM"])
        self.assertIn("учебник", result["negative_phrases"])
        self.assertEqual(result["clusters"]["service"][0]["count"], 1)
        self.assertEqual(result["clusters"]["related_direction"][0]["name"], "Интеграция CRM с ERP")
        self.assertEqual(len(result["niches"]), 1)

    def test_economic_sort_preserves_zero_and_negative_profit_without_inventing_cpc(self):
        inputs = valid_inputs(average_order_value=10000, margin_percent=50, conversion_percent=2)
        classified = [classification("дорогой клик"), classification("дешевый клик", business_value=2), classification("неизвестный клик")]
        rows = [{"phrase": classified[0]["phrase"], "cpc": 120, "source": "user", "frequency": None},
                {"phrase": classified[1]["phrase"], "cpc": 0, "source": "user", "frequency": None},
                {"phrase": classified[2]["phrase"], "source": "wordstat", "frequency": 500}]
        result = build_result(inputs, rows, classified, {})
        self.assertEqual([row["profit_per_click"] for row in result["commercial"]], [100, -20, None])
        self.assertEqual(result["commercial"][0]["break_even_cpc"], 100)
        self.assertEqual([row["rank"] for row in result["commercial"]], [1, 2, 3])
        self.assertNotIn("cpc", result["commercial"][2])

    def test_rejects_partial_economics_non_finite_values_and_excessive_inputs(self):
        for extra in ({"margin_percent": 20}, {"queries": [{"phrase": "CRM", "cpc": float("nan")}]},
                      {"average_order_value": float("inf"), "margin_percent": 50, "conversion_percent": 1},
                      {"limit": 2000}, {"queries": [{"phrase": "x"}] * 21}, {"regions": [0]}):
            with self.subTest(extra=extra):
                self.assertFalse(KeywordInputSerializer(data={"seed": "CRM", **extra}).is_valid())

    @patch("crm.services.keyword_analysis.resolve_keyword_analysis_llm_target", return_value=None)
    @patch("crm.services.keyword_analysis.collect_wordstat")
    def test_missing_model_does_not_consume_wordstat_quota(self, collect, target):
        with self.assertRaises(KeywordAnalysisError):
            analyze_keywords(valid_inputs())
        collect.assert_not_called()

    @patch("crm.services.keyword_analysis.requests.post")
    def test_rejects_incomplete_invented_duplicate_and_invalid_model_output(self, post):
        target = SimpleNamespace(api_key="secret", model="test-model", base_url="https://llm.test/v1", organization="", project="")
        rows = [{"phrase": "CRM"}, {"phrase": "CRM цена"}]
        cases = [[classification("CRM")], [classification("CRM"), classification("выдумка")],
                 [classification("CRM"), classification("CRM")],
                 [classification("CRM"), classification("CRM цена", relevance=99)]]
        for case in cases:
            post.return_value = Mock(json=lambda: {"choices": [{"message": {"content": json.dumps({"queries": case})}}]})
            with self.assertRaises(KeywordAnalysisError):
                classify_queries(target, valid_inputs(), rows)


@override_settings(WORDSTAT_API_KEY="private-wordstat-key", WORDSTAT_FOLDER_ID="folder-id")
class WordstatCollectionTests(SimpleTestCase):
    @patch("crm.services.keyword_analysis.requests.post")
    def test_cloud_contract_associations_deduplication_and_metric_provenance(self, post):
        post.return_value = Mock(status_code=200, json=lambda: {
            "results": [{"phrase": "CRM", "count": "1000"}, {"phrase": "CRM цена", "count": "250"}],
            "associations": [{"phrase": "crm цена", "count": "250"}, {"phrase": "ERP для завода", "count": "80"}],
        })
        inputs = valid_inputs(regions=[213], queries=[{"phrase": " crm  цена ", "cpc": 42}, {"phrase": "новый ключ"}])
        rows, metadata = collect_wordstat(inputs)
        request = post.call_args.kwargs
        self.assertEqual(post.call_args.args[0], "https://searchapi.api.cloud.yandex.net/v2/wordstat/topRequests")
        self.assertEqual(request["headers"]["Authorization"], "Api-Key private-wordstat-key")
        self.assertEqual(request["json"]["folderId"], "folder-id")
        self.assertEqual(request["json"]["regions"], ["213"])
        self.assertEqual(len(rows), 4)
        self.assertEqual(rows[1]["frequency"], 250)
        self.assertEqual(rows[1]["cpc"], 42)
        self.assertEqual(rows[2]["source"], "wordstat_association")
        self.assertIsNone(rows[3]["frequency"])
        self.assertEqual(metadata["observed_count"], 3)

    @patch("crm.services.keyword_analysis.requests.post")
    def test_upstream_errors_do_not_expose_credentials_or_bodies(self, post):
        for code in (401, 403, 429, 500):
            response = Mock(status_code=code)
            response.raise_for_status.side_effect = requests.HTTPError("private-wordstat-key")
            post.return_value = response
            with self.assertRaises(KeywordAnalysisError) as error:
                collect_wordstat(valid_inputs())
            self.assertNotIn("private-wordstat-key", str(error.exception))

    @override_settings(WORDSTAT_API_KEY="")
    @patch("crm.services.keyword_analysis.requests.post")
    def test_missing_key_has_actionable_error_without_request(self, post):
        with self.assertRaisesMessage(KeywordAnalysisError, "WORDSTAT_API_KEY"):
            collect_wordstat(valid_inputs())
        post.assert_not_called()

    @patch("crm.services.keyword_analysis.requests.post")
    def test_malformed_response_is_rejected(self, post):
        for payload in ([], {}, {"results": [{}]}, {"results": [], "associations": {}}):
            post.return_value = Mock(status_code=200, json=lambda: payload)
            with self.assertRaises(KeywordAnalysisError):
                collect_wordstat(valid_inputs())


@override_settings(OPENAI_API_KEY="", INTEGRATIONS_SECRET_KEY="keyword-test-encryption-key")
class KeywordAnalysisApiTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.user = get_user_model().objects.create_user(username="keyword-staff", is_staff=True)
        self.other = get_user_model().objects.create_user(username="other-keyword-staff", is_staff=True)
        self.client.force_authenticate(self.user)
        self.url = reverse("keyword-analysis-list")

    def test_all_endpoints_require_staff(self):
        analysis = KeywordAnalysis.objects.create(owner=self.user, seed="CRM")
        urls = [self.url, reverse("keyword-analysis-detail", args=[analysis.pk]), reverse("keyword-analysis-export", args=[analysis.pk])]
        for user in (None, get_user_model().objects.create_user(username="ordinary")):
            self.client.force_authenticate(user)
            for url in urls:
                self.assertIn(self.client.get(url).status_code, (401, 403))
            self.assertIn(self.client.post(self.url, {"seed": "CRM"}).status_code, (401, 403))

    @override_settings(WORDSTAT_API_KEY="wordstat-secret", WORDSTAT_FOLDER_ID="folder", OPENAI_API_KEY="llm-secret")
    @patch("crm.services.keyword_analysis.requests.post")
    def test_full_pipeline_preserves_observed_frequency_and_excludes_learning_queries(self, post):
        post.side_effect = [
            Mock(status_code=200, json=lambda: {"results": [{"phrase": "CRM для завода", "count": "600"}],
                                                "associations": [{"phrase": "CRM учебник", "count": "70"}]}),
            Mock(json=lambda: {"choices": [{"finish_reason": "stop", "message": {"content": json.dumps({"queries": [
                classification("CRM для завода"), classification("CRM учебник", intent="education", negative_phrase="учебник")
            ]})}}]}),
        ]
        response = self.client.post(self.url, {"seed": "CRM", "regions": [213]}, format="json")
        self.assertEqual(response.status_code, 201)
        result = response.data["result"]
        self.assertEqual(result["summary"], {"total": 2, "commercial": 1, "excluded": 1})
        self.assertEqual(result["commercial"][0]["frequency"], 600)
        self.assertEqual(result["excluded"][0]["frequency"], 70)
        self.assertEqual(result["negative_phrases"], ["учебник"])
        self.assertEqual(post.call_count, 2)
        self.assertNotIn("wordstat-secret", json.dumps(response.data))
        self.assertNotIn("llm-secret", json.dumps(response.data))

    @patch("api.v1.keyword_analyses.views.analyze_keywords")
    def test_create_persists_inputs_and_private_history(self, analyze):
        analyze.return_value = {"summary": {"total": 1, "commercial": 1, "excluded": 0}, "commercial": []}
        response = self.client.post(self.url, {"seed": "CRM", "business": "B2B"}, format="json")
        self.assertEqual(response.status_code, 201)
        analysis = KeywordAnalysis.objects.get(pk=response.data["id"])
        self.assertEqual(analysis.owner, self.user)
        self.assertEqual(analysis.inputs["business"], "B2B")
        self.assertEqual(self.client.get(self.url).data["count"], 1)
        self.assertEqual(self.client.get(reverse("keyword-analysis-detail", args=[analysis.pk])).data["result"], analyze.return_value)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(self.url).data["count"], 0)
        self.assertEqual(self.client.get(reverse("keyword-analysis-detail", args=[analysis.pk])).status_code, 404)
        self.assertEqual(self.client.get(reverse("keyword-analysis-export", args=[analysis.pk])).status_code, 404)

    @patch("api.v1.keyword_analyses.views.analyze_keywords", side_effect=KeywordAnalysisError("Wordstat недоступен"))
    def test_failed_analysis_is_not_saved(self, analyze):
        response = self.client.post(self.url, {"seed": "CRM"}, format="json")
        self.assertEqual(response.status_code, 503)
        self.assertFalse(KeywordAnalysis.objects.exists())

    @patch("api.v1.keyword_analyses.views.analyze_keywords")
    def test_rejects_invalid_inputs_before_provider_call(self, analyze):
        self.assertEqual(self.client.post(self.url, {"seed": ""}, format="json").status_code, 400)
        analyze.assert_not_called()

    def test_exports_all_classifications_and_protects_against_csv_formulas(self):
        analysis = KeywordAnalysis.objects.create(owner=self.user, seed="CRM", result={
            "commercial": [{"phrase": "=HYPERLINK(1)", "reason": "обычный;текст"}],
            "excluded": [{"phrase": "учебник"}], "negative_phrases": ["@формула", "скачать"],
        })
        url = reverse("keyword-analysis-export", args=[analysis.pk])
        response = self.client.get(url)
        content = response.content.decode("utf-8-sig")
        self.assertEqual(response.status_code, 200)
        self.assertIn("'=HYPERLINK(1)", content)
        self.assertIn('"обычный;текст"', content)
        self.assertIn("Исключён;учебник", content)
        self.assertIn("'@формула", self.client.get(url, {"kind": "negatives"}).content.decode("utf-8-sig"))
        self.assertEqual(self.client.get(url, {"kind": "unknown"}).status_code, 400)

    @patch("api.v1.keyword_analyses.views.analyze_keywords", return_value={})
    def test_provider_calls_are_rate_limited_but_history_remains_accessible(self, analyze):
        for _ in range(10):
            self.assertEqual(self.client.post(self.url, {"seed": "CRM"}, format="json").status_code, 201)
        self.assertEqual(self.client.post(self.url, {"seed": "CRM"}, format="json").status_code, 429)
        self.assertEqual(analyze.call_count, 10)
        self.assertEqual(self.client.get(self.url).status_code, 200)

    def test_keyword_routing_does_not_use_touch_only_provider(self):
        provider = LlmProviderAccount.objects.create(name="Touch only", use_for_touch_analysis=True,
                                                     base_url="https://llm.test/v1", model="test-model")
        provider.set_api_key("secret")
        provider.save()
        self.assertIsNone(resolve_keyword_analysis_llm_target())
        provider.use_for_keyword_analysis = True
        provider.save()
        self.assertEqual(resolve_keyword_analysis_llm_target().provider_account_id, provider.pk)
