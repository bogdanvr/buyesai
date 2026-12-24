from django.contrib.sitemaps import Sitemap
from django.urls import reverse

from main.catalog import CASES, SOLUTIONS


class StaticViewSitemap(Sitemap):
    changefreq = "weekly"

    def items(self):
        return [
            *(reverse(page) for page in ("main", "solutions", "cases", "about", "contacts", "privacy")),
            *(reverse("solution_detail", args=[slug]) for slug in SOLUTIONS),
            *(reverse("case_detail", args=[slug]) for slug in CASES),
        ]

    def location(self, item):
        return item
