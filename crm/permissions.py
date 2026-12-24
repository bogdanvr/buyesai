# Match complete role codes and names. A substring in an unrelated role is insufficient.
LEADERSHIP_ROLES = {
    "director", "head", "owner", "admin", "ceo", "lead", "supervisor",
    "руководитель", "директор", "управляющий", "супервайзер",
}


def can_view_all_company_communications(user) -> bool:
    if not (user and user.is_authenticated and user.is_staff and user.is_active):
        return False
    if user.is_superuser:
        return True
    assignments = user.crm_user_role_assignments.filter(role__is_active=True).select_related("role")
    return any(
        value.strip().lower() in LEADERSHIP_ROLES
        for assignment in assignments
        for value in (assignment.role.code, assignment.role.name)
    )
