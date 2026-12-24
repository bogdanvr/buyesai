from django.test import Client, TestCase, override_settings
from django.urls import reverse

from crm.models import Lead
from main.catalog import CASES, SOLUTIONS
from main.models import FormSubmission, WebsiteSessionEvent


@override_settings(DADATA_KEY="", BOT_TOKEN="")
class PublicPagesTests(TestCase):
    def test_public_pages_and_sitemap(self):
        sitemap = self.client.get("/sitemap.xml")
        self.assertEqual(sitemap.status_code, 200)
        paths = [reverse(page) for page in ("main", "solutions", "cases", "about", "contacts", "privacy")]
        paths.extend(reverse("case_detail", args=[slug]) for slug in CASES)
        paths.extend(reverse("solution_detail", args=[slug]) for slug in SOLUTIONS)
        for path in paths:
            with self.subTest(path=path):
                page = self.client.get(path)
                self.assertContains(page, "<h1", count=1)
                self.assertContains(page, 'id="cta-final"')
                self.assertContains(page, f'href="https://buyes.pro{path}"')
                self.assertContains(sitemap, f"{path}</loc>")
                self.assertIn("csrftoken", page.cookies)
        for base in ("cases", "solutions"):
            self.assertEqual(self.client.get(f"/{base}/unknown/").status_code, 404)

    def test_every_case_is_linked_in_both_directions(self):
        home = self.client.get("/")
        self.assertContains(home, 'class="form-consent"', count=4)
        self.assertContains(home, 'href="/privacy/"', count=5)
        self.assertContains(home, 'class="hero-form"')
        for slug, project in CASES.items():
            case = reverse("case_detail", args=[slug])
            solution = reverse("solution_detail", args=[project["solution"]])
            self.assertContains(home, f'href="{case}"')
            self.assertContains(self.client.get(solution), f'href="{case}"')
            page = self.client.get(case)
            self.assertContains(page, f'href="{solution}"')
            self.assertContains(page, project["metrics"][0][0])

    def test_case_visit_to_qualified_lead(self):
        client = Client(enforce_csrf_checks=True)
        page = client.get("/cases/electrical-supplies/")
        token = page.cookies["csrftoken"].value
        details = {
            "session_id": "project-evaluation",
            "page_url": "https://buyes.pro/cases/electrical-supplies/",
            "utm_data": {"utm_source": "yandex", "utm_campaign": "b2b"},
        }
        for event, label in [("case_viewed", "Продажи"), ("form_started", "Обсудить похожий проект")]:
            response = client.post(
                reverse("track_website_event"),
                {**details, "event_type": event, "label": label},
                content_type="application/json",
                HTTP_X_CSRFTOKEN=token,
            )
            self.assertEqual(response.status_code, 200)

        payload = {
            **details, "consent": True, "phone": "+7 (900) 000-00-01", "context": "Продажи",
            "topic": "Обсудить похожий проект", "message": "Помочь с заявками",
        }
        result = client.post(
            reverse("send_form"), {"form_type": "discuss", "payload": payload},
            content_type="application/json", HTTP_X_CSRFTOKEN=token,
        )
        self.assertTrue(result.json()["ok"])
        self.assertTrue(FormSubmission.objects.get().telegram_pending)
        lead = Lead.objects.get(pk=result.json()["crm_lead_id"])
        self.assertEqual(lead.payload["context"], "Продажи")
        self.assertEqual(lead.utm_data, details["utm_data"])
        self.assertEqual([item["event"] for item in lead.history], ["case_viewed", "form_started", "form_submitted"])

    def test_missing_consent_rejects_submission(self):
        response = self.client.post(
            reverse("send_form"),
            {"form_type": "plan", "payload": {"phone": "+79990000000"}},
            content_type="application/json",
        )
        self.assertEqual(response.json()["error"], "consent_required")
        self.assertFalse(FormSubmission.objects.exists())

    def test_incomplete_phone_does_not_count_as_conversion(self):
        response = self.client.post(
            reverse("send_form"),
            {"form_type": "plan", "payload": {"phone": "+7", "session_id": "invalid"}},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400)
        self.assertFalse(WebsiteSessionEvent.objects.exists())
        self.assertFalse(FormSubmission.objects.exists())
        self.assertFalse(Lead.objects.exists())

    def test_shared_browser_preserves_different_contacts_and_repeat_requests(self):
        def send(phone, **data):
            result = self.client.post(
                reverse("send_form"),
                {"form_type": "discuss", "payload": {"consent": True, "phone": phone, "session_id": "shared", **data}},
                content_type="application/json",
            )
            return result.json()["crm_lead_id"]

        first = send("+79000000011", topic="Проверить расчёт", estimate={
            "operations": 1000, "minutes": 10, "percent": 30, "hours": "50",
        })
        other = send("+79000000022", message="Другой отдел")
        self.assertNotEqual(first, other)
        self.assertEqual(send("89000000011", message="Нужен пилот"), first)
        lead = Lead.objects.get(pk=first)
        self.assertIn("50 ч в месяц", lead.description)
        self.assertIn("Нужен пилот", lead.description)
        self.assertNotIn("Другой отдел", lead.description)
        self.assertEqual(Lead.objects.count(), 2)
