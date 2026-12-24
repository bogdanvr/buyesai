from rest_framework.permissions import BasePermission


class IsActiveStaff(BasePermission):
    """Default for internal CRM resources, including safe methods."""

    def has_permission(self, request, view):
        user = request.user
        return bool(user and user.is_authenticated and user.is_active and user.is_staff)
