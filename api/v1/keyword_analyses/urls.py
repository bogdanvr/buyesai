from rest_framework.routers import DefaultRouter

from .views import KeywordAnalysisViewSet

router = DefaultRouter()
router.register("", KeywordAnalysisViewSet, basename="keyword-analysis")
urlpatterns = router.urls
