from django.http import Http404
from django.shortcuts import render
from django.views.decorators.csrf import ensure_csrf_cookie

from .catalog import CASES, SOLUTIONS


@ensure_csrf_cookie
def public_page(request, page, slug=None):
    context = {"page": page, "solutions": SOLUTIONS, "cases": CASES}
    if page == "case":
        if slug not in CASES:
            raise Http404
        case = CASES[slug]
        context.update(case=case, solution=SOLUTIONS[case["solution"]], topic=case["title"])
    elif page == "solution":
        if slug not in SOLUTIONS:
            raise Http404
        solution = SOLUTIONS[slug]
        context.update(solution=solution, slug=slug, case=CASES.get(solution.get("case")), topic=solution["title"])
    return render(request, f"{page}.html", context)
