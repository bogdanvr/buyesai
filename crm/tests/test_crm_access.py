from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.test import APITestCase

from crm.models import Activity, Client, Deal, DealStage
from crm_communications.models import Conversation


class CrmAccessTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.staff = get_user_model().objects.create_user("manager", is_staff=True)
        cls.regular = get_user_model().objects.create_user("regular")
        cls.company = Client.objects.create(name="Company 001")
        cls.other = Client.objects.create(name="Company 002")
        cls.deal = Deal.objects.create(client=cls.company, owner=cls.staff, title="Proposal",
                                       stage=DealStage.objects.create(name="Open", code="open_test"))
        cls.mine = Conversation.objects.create(channel="email", client=cls.company)
        cls.theirs = Conversation.objects.create(channel="email", client=cls.other)

    def test_internal_resources(self):
        for user in (None, self.regular):
            self.client.force_authenticate(user=user)
            for section in ("clients", "contacts", "leads", "deals", "activities", "touches",
                            "automation-queue", "communications/conversations", "meta/users"):
                url = "/api/v1/" + section + "/"
                for method in ("get", "options", "head", "post"):
                    with self.subTest(section=section, method=method):
                        self.assertIn(getattr(self.client, method)(url).status_code, [401, 403])
            self.assertIn(self.client.get(f"/api/v1/clients/{self.company.pk}/").status_code, [401, 403])

    def test_conversations(self):
        self.client.force_authenticate(user=self.staff)
        url = "/api/v1/communications/conversations/"
        self.assertEqual(self.client.get(url).data["count"], 1)
        self.assertEqual(self.client.get(url + str(self.theirs.pk) + "/").status_code, 404)
        self.assertEqual(self.client.get(url, {"client": self.other.pk}).data["count"], 0)
        self.staff.is_superuser = True
        self.assertEqual(self.client.get(url).data["count"], 2)

    def test_lists(self):
        self.client.force_authenticate(user=self.staff)
        for section in ("clients", "contacts", "leads", "deals", "activities", "touches"):
            with self.subTest(section=section):
                response = self.client.get(f"/api/v1/{section}/?ordering=crm")
                self.assertEqual(response.status_code, 200)
        Client.objects.bulk_create([Client(name=f"Company {i:03d}", inn=str(1000000000 + i)) for i in range(3, 206)])
        data = self.client.get("/api/v1/clients/?ordering=crm&q=1000000205").data
        self.assertEqual(data["count"], 1)
        self.assertEqual(data["results"][0]["name"], "Company 205")
        self.assertEqual(self.client.get("/api/v1/activities/?client=abc").status_code, 400)

    def test_tasks(self):
        self.client.force_authenticate(user=self.staff)
        now = timezone.localtime().replace(hour=14, minute=0, second=0, microsecond=0)
        url = "/api/v1/deals/?without_tasks=true&ordering=crm"
        self.assertEqual(self.client.get(url).data["count"], 1)
        for i, minutes in enumerate([-1, 0, 599, 600, None]):
            Activity.objects.create(type="task", subject=str(i), deal=self.deal, client=self.company,
                                    due_at=now + timedelta(minutes=minutes) if minutes is not None else None)
        self.assertEqual(self.client.get(url).data["count"], 0)
        self.assertEqual(self.client.get("/api/v1/deals/").data["results"][0]["open_tasks_count"], 5)
        with patch("api.v1.activities.views.timezone.now", return_value=now):
            for key, count in (("today", 2), ("overdue", 1), ("undated", 1)):
                data = self.client.get("/api/v1/activities/", {"ordering": "crm", "due_bucket": key,
                                       "client": [self.company.pk, self.other.pk]}).data
                self.assertEqual(data["count"], count)

    def test_company_counts_and_cyrillic(self):
        company = self.company
        company.name = "Омск + Сервис"
        company.save()
        Activity.objects.create(type="task", subject="Встреча", deal=self.deal, client=company)
        self.client.force_authenticate(user=self.staff)
        rows = self.client.get("/api/v1/clients/", {"ordering": "crm", "q": "омск + с"}).data
        self.assertEqual(rows["count"], 1)
        self.assertEqual(rows["results"][0]["open_tasks_count"], 1)
        self.assertEqual(rows["results"][0]["open_deals_count"], 1)

    def test_status_groups_and_pagination(self):
        self.client.force_authenticate(user=self.staff)
        for status in ("todo", "in_progress", "done"):
            Activity.objects.create(type="task", subject=status, status=status, is_done=status == "done")
        rows = self.client.get("/api/v1/activities/", {
            "ordering": "crm", "type": "task", "status_label": ["В работе", "Новая"], "page_size": 1,
        }).data
        self.assertEqual(rows["count"], 2)
        self.assertEqual(rows["stats"]["total"], 3)
        self.assertIsNotNone(rows["next"])
        self.assertEqual(self.client.get("/api/v1/activities/?due_bucket=bad").status_code, 400)

    def test_staff_page_and_local_assets(self):
        self.assertEqual(self.client.get("/crm/").status_code, 302)
        self.client.force_login(self.staff)
        response = self.client.get("/crm/")
        self.assertContains(response, "crm/collections.js")
        self.assertContains(response, "Фильтры")
        self.assertNotContains(response, "cdn.tailwindcss.com")
        self.assertIn("csrftoken", response.cookies)
        for asset in ("js/crm/collections.js", "js/vendor/vue.global.prod.js",
                      "css/crm-tailwind.css", "js/crm-app.js"):
            response = self.client.get("/crm/_asset/" + asset)
            self.assertEqual(response.status_code, 200)
            response.close()
        self.assertEqual(self.client.get("/crm/_asset/js/main.js").status_code, 404)

    def test_binding_another_managers_company_is_refused(self):
        self.client.force_authenticate(user=self.staff)
        url = f"/api/v1/communications/conversations/{self.mine.pk}/bind/"
        self.assertEqual(self.client.post(url, {"client": self.other.pk}).status_code, 403)
        self.mine.refresh_from_db()
        self.assertEqual(self.mine.client_id, self.company.pk)

    def test_deal_query_count_does_not_grow_per_row(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        self.client.force_authenticate(user=self.staff)
        Deal.objects.bulk_create([
            Deal(title=f"Deal {i}", owner=self.staff, client=self.company, stage=self.deal.stage)
            for i in range(49)
        ])
        counts = []
        for size in (1, 50):
            with CaptureQueriesContext(connection) as queries:
                response = self.client.get(f"/api/v1/deals/?ordering=crm&page_size={size}")
                self.assertEqual(len(response.data["results"]), size)
            counts.append(len(queries))
        self.assertEqual(*counts)
