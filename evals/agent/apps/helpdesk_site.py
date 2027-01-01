"""The site that runs django-helpdesk for the exam. Usage: helpdesk_site.py seed | run (PORT, data.db in the current folder)."""
import json
import os
import sys

import django
from django.conf import settings

settings.configure(
    DEBUG=True, SECRET_KEY="local-exam-only", ROOT_URLCONF=__name__, ALLOWED_HOSTS=["*"], USE_TZ=True, TIME_ZONE="UTC", LANGUAGE_CODE="en-us", STATIC_URL="/static/", MEDIA_ROOT="media", MEDIA_URL="/media/",
    DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": "data.db", "OPTIONS": {"timeout": 20}}}, DEFAULT_AUTO_FIELD="django.db.models.AutoField", SITE_ID=1,
    EMAIL_BACKEND="django.core.mail.backends.dummy.EmailBackend", LOGIN_URL="/login/", LOGIN_REDIRECT_URL="/",
    INSTALLED_APPS=["django.contrib.admin", "django.contrib.auth", "django.contrib.contenttypes", "django.contrib.sessions", "django.contrib.messages", "django.contrib.sites", "django.contrib.humanize", "django.contrib.staticfiles", "account", "pinax.invitations", "pinax.teams", "reversion", "rest_framework", "helpdesk"],
    MIDDLEWARE=["django.contrib.sessions.middleware.SessionMiddleware", "django.middleware.common.CommonMiddleware", "django.middleware.csrf.CsrfViewMiddleware", "django.contrib.auth.middleware.AuthenticationMiddleware", "django.contrib.messages.middleware.MessageMiddleware"],
    TEMPLATES=[{"BACKEND": "django.template.backends.django.DjangoTemplates", "APP_DIRS": True, "OPTIONS": {"context_processors": ["django.template.context_processors.debug", "django.template.context_processors.request", "django.contrib.auth.context_processors.auth", "django.template.context_processors.media", "django.template.context_processors.static", "django.contrib.messages.context_processors.messages"]}}],
)
django.setup()

from django.contrib import admin  # noqa: E402
from django.contrib.auth.models import User  # noqa: E402
from django.http import JsonResponse  # noqa: E402
from django.urls import include, path  # noqa: E402
from django.views.decorators.csrf import csrf_exempt  # noqa: E402
from helpdesk.models import FollowUp, KBCategory, KBItem, Queue, Ticket  # noqa: E402

MODELS = {"ticket": Ticket, "queue": Queue, "followup": FollowUp, "category": KBCategory}


def data(_request):
    return JsonResponse({
        "tickets": [[t.title, t.description or "", t.queue.title, t.priority, t.status, t.assigned_to.username if t.assigned_to else "", str(t.due_date or "")[:10], t.submitter_email or ""] for t in Ticket.objects.all()],
        # A new ticket keeps its description also as a first comment.
        "comments": [[f.ticket.title, f.comment] for f in FollowUp.objects.exclude(comment="").exclude(comment=None) if f.comment != f.ticket.description],
        "queues": [q.title for q in Queue.objects.all()],
        "categories": [[c.title, c.description] for c in KBCategory.objects.all()],
    })


@csrf_exempt
def change(request):
    ask = json.loads(request.body)
    model = MODELS[ask["model"]]
    if ask["op"] == "add":
        model.objects.create(**ask["values"])
    elif ask["op"] == "set":
        model.objects.filter(pk=ask["id"]).update(**ask["values"])
    else:
        model.objects.filter(**ask["values"]).delete()
    return JsonResponse({})


urlpatterns = [path("exam/data", data), path("exam/change", change), path("admin/", admin.site.urls), path("", include("helpdesk.urls", namespace="helpdesk"))]


def seed():
    from django.core.management import call_command
    call_command("migrate", verbosity=0)
    User.objects.create_superuser("demo", "demo@example.com", "demo-pass-1", first_name="Demo", last_name="User")
    maria = User.objects.create_user("maria", "maria@example.com", "demo-pass-1", first_name="Maria", last_name="Lopez", is_staff=True)
    support, billing = [Queue.objects.create(title=t, slug=t.lower(), allow_public_submission=True) for t in ("Support", "Billing")]
    for title, queue, text, priority, who in [
        ("Printer does not print", support, "The one on the second floor.", 3, None), ("Invoice sent twice", billing, "Invoice 1042.", 2, maria),
        ("Cannot sign in", support, "It says that the password is wrong.", 3, maria), ("Refund for a cancelled order", billing, "Order 77.", 4, None), ("New laptop for Julia", support, "She starts on Monday.", 5, None),
    ]:
        Ticket.objects.create(title=title, queue=queue, description=text, priority=priority, assigned_to=who, submitter_email="client@example.com")
    guides = KBCategory.objects.create(name="Guides", title="Guides", slug="guides", description="How to do things.", public=True)
    KBItem.objects.create(category=guides, title="Connect to the printer", question="How do I connect to the printer?", answer="Open the settings and choose Floor 2.")


if __name__ == "__main__":
    sys.modules[__name__ if __name__ != "__main__" else "helpdesk_site"] = sys.modules["__main__"]
    if sys.argv[1] == "seed":
        seed()
    else:
        from django.core.management import call_command
        call_command("runserver", f"127.0.0.1:{os.environ['PORT']}", use_reloader=False)
