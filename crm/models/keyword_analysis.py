from django.conf import settings
from django.db import models


class KeywordAnalysis(models.Model):
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="keyword_analyses")
    seed = models.CharField(max_length=200)
    inputs = models.JSONField(default=dict)
    result = models.JSONField(default=dict)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-created_at", "-id")
        verbose_name = "Анализ семантики"
        verbose_name_plural = "Анализы семантики"
