from decimal import Decimal
from pathlib import Path

from django.core.files import File
from django.db import IntegrityError, transaction
from django.utils import timezone

from crm.models import Client, ClientDocument, Contact, Deal, Lead, LeadDocument
from crm.models.lead import normalize_lead_phone
from main.tracking import (
    FUNNEL_EVENTS,
    build_tracking_actions,
    get_primary_tracking_source,
    sync_lead_tracking_data,
)


def _text_or_empty(value) -> str:
    return str(value or "").strip()


def _merge_text_blocks(current: str, extra: str) -> str:
    normalized_current = str(current or "").strip()
    normalized_extra = str(extra or "").strip()
    if not normalized_current:
        return normalized_extra
    if not normalized_extra:
        return normalized_current
    return f"{normalized_current}\n\n{normalized_extra}"


def _lead_history_event_label(item: dict) -> str:
    event_code = _text_or_empty((item or {}).get("event"))
    if event_code in FUNNEL_EVENTS:
        label = _text_or_empty(item.get("label"))
        return f"{FUNNEL_EVENTS[event_code]} — {label}" if label else FUNNEL_EVENTS[event_code]
    if event_code == "page_view":
        return "Просмотр страницы"
    if event_code == "chat_opened":
        return "Открытие чата"
    if event_code == "first_message_sent":
        return "Первое сообщение"
    if event_code == "phone_clicked":
        return "Клик по телефону"
    if event_code == "messenger_clicked":
        return "Клик по мессенджеру"
    if event_code == "form_submitted":
        form_type = _text_or_empty((item or {}).get("form_type"))
        return f"Отправка формы {form_type}" if form_type else "Отправка формы"
    return event_code or "Событие сайта"


def build_lead_history_event_log(history: list[dict] | None) -> str:
    chunks: list[str] = []
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        timestamp = _text_or_empty(item.get("timestamp"))
        if not timestamp:
            continue
        label = _lead_history_event_label(item)
        chunks.append(
            "\n".join(
                [
                    timestamp,
                    f"Результат: {label}",
                    "event_type: system",
                    "priority: low",
                    "title: Системное событие",
                ]
            )
        )
    return "\n\n".join(chunk for chunk in chunks if chunk)


def build_lead_combined_event_log(lead: Lead) -> str:
    stored_events = str(getattr(lead, "events", "") or "").strip()
    history_events = build_lead_history_event_log(getattr(lead, "history", []) or [])
    return _merge_text_blocks(stored_events, history_events)


def _merge_dicts(base: dict | None, extra: dict | None) -> dict:
    result = dict(base) if isinstance(base, dict) else {}
    if isinstance(extra, dict):
        for key, value in extra.items():
            result[key] = value
    return result


def _extract_company_profile(payload: dict) -> dict:
    company_data = payload.get("company_data")
    profile = company_data if isinstance(company_data, dict) else {}

    name = (
        _text_or_empty(profile.get("name"))
        or _text_or_empty(payload.get("company_name"))
        or _text_or_empty(payload.get("company"))
    )
    legal_name = _text_or_empty(profile.get("legal_name")) or _text_or_empty(payload.get("company_legal_name"))
    inn = _text_or_empty(profile.get("inn")) or _text_or_empty(payload.get("company_inn"))
    address = _text_or_empty(profile.get("address")) or _text_or_empty(payload.get("company_address"))
    industry = (
        _text_or_empty(profile.get("industry"))
        or _text_or_empty(payload.get("company_industry"))
        or _text_or_empty(payload.get("industry"))
    )
    okved = _text_or_empty(profile.get("okved")) or _text_or_empty(payload.get("company_okved"))
    if not industry and okved:
        industry = f"ОКВЭД {okved}"

    raw_okveds = profile.get("okveds")
    okveds = []
    if isinstance(raw_okveds, list):
        for entry in raw_okveds:
            if not isinstance(entry, dict):
                continue
            code = _text_or_empty(entry.get("code") or entry.get("okved"))
            okved_name = _text_or_empty(entry.get("name") or entry.get("title"))
            if not code and not okved_name:
                continue
            okveds.append(
                {
                    "code": code,
                    "name": okved_name,
                    "main": bool(entry.get("main")),
                }
            )
    if okved and not okveds:
        okveds.append({"code": okved, "name": industry, "main": True})

    director_data = profile.get("director") if isinstance(profile.get("director"), dict) else {}
    director = {
        "name": _text_or_empty(director_data.get("name")),
        "position": _text_or_empty(director_data.get("position")),
        "phone": _text_or_empty(director_data.get("phone")),
        "email": _text_or_empty(director_data.get("email")),
    }

    return {
        "name": name,
        "legal_name": legal_name,
        "inn": inn,
        "address": address,
        "industry": industry,
        "okved": okved,
        "okveds": okveds,
        "director": director,
    }


def _split_full_name(full_name: str) -> tuple[str, str]:
    normalized = " ".join(str(full_name or "").split()).strip()
    if not normalized:
        return "", ""
    parts = normalized.split(" ")
    if len(parts) == 1:
        return parts[0], ""
    return parts[0], " ".join(parts[1:])


def _upsert_director_contact(*, client: Client, director: dict) -> None:
    full_name = _text_or_empty(director.get("name"))
    if not full_name:
        return

    first_name, last_name = _split_full_name(full_name)
    phone = _text_or_empty(director.get("phone"))
    position = _text_or_empty(director.get("position"))
    email = _text_or_empty(director.get("email"))

    contact = None
    if first_name or last_name:
        contact = (
            Contact.objects.filter(
                client=client,
                first_name__iexact=first_name,
                last_name__iexact=last_name,
            )
            .order_by("id")
            .first()
        )
    if contact is None and phone:
        contact = Contact.objects.filter(client=client, phone=phone).order_by("id").first()

    if contact is None:
        contact = Contact.objects.create(
            client=client,
            first_name=first_name,
            last_name=last_name,
            position=position,
            phone=phone,
            email=email,
            is_primary=not Contact.objects.filter(client=client, is_primary=True).exists(),
        )
        return

    update_fields = []
    if first_name and contact.first_name != first_name:
        contact.first_name = first_name
        update_fields.append("first_name")
    if last_name and contact.last_name != last_name:
        contact.last_name = last_name
        update_fields.append("last_name")
    if position and contact.position != position:
        contact.position = position
        update_fields.append("position")
    if phone and contact.phone != phone:
        contact.phone = phone
        update_fields.append("phone")
    if email and contact.email != email:
        contact.email = email
        update_fields.append("email")
    if update_fields:
        update_fields.append("updated_at")
        contact.save(update_fields=update_fields)


def _upsert_contact_from_lead(*, client: Client, lead: Lead) -> None:
    full_name = _text_or_empty(getattr(lead, "name", ""))
    phone = _text_or_empty(getattr(lead, "phone", ""))
    email = _text_or_empty(getattr(lead, "email", ""))
    if not full_name and not phone and not email:
        return

    first_name, last_name = _split_full_name(full_name)
    contact = None
    if email:
        contact = Contact.objects.filter(client=client, email__iexact=email).order_by("id").first()
    if contact is None and (first_name or last_name):
        contact = (
            Contact.objects.filter(
                client=client,
                first_name__iexact=first_name,
                last_name__iexact=last_name,
            )
            .order_by("id")
            .first()
        )
    if contact is None and phone:
        contact = Contact.objects.filter(client=client, phone=phone).order_by("id").first()

    if contact is None:
        Contact.objects.create(
            client=client,
            first_name=first_name,
            last_name=last_name,
            phone=phone,
            email=email,
            is_primary=not Contact.objects.filter(client=client, is_primary=True).exists(),
        )
        return

    update_fields = []
    if first_name and contact.first_name != first_name:
        contact.first_name = first_name
        update_fields.append("first_name")
    if last_name and contact.last_name != last_name:
        contact.last_name = last_name
        update_fields.append("last_name")
    if phone and contact.phone != phone:
        contact.phone = phone
        update_fields.append("phone")
    if email and contact.email != email:
        contact.email = email
        update_fields.append("email")
    if update_fields:
        update_fields.append("updated_at")
        contact.save(update_fields=update_fields)


def sync_lead_contact_to_client(*, lead: Lead, client: Client) -> None:
    if client is None:
        return

    client_update_fields = []
    lead_email = _text_or_empty(getattr(lead, "email", ""))
    if lead_email and not _text_or_empty(client.email):
        client.email = lead_email
        client_update_fields.append("email")
    if client_update_fields:
        client_update_fields.append("updated_at")
        client.save(update_fields=client_update_fields)

    _upsert_contact_from_lead(client=client, lead=lead)


def _find_duplicate_lead(*, payload: dict, website_session=None) -> Lead | None:
    # A browser can be shared. A new number must not replace a previous contact.
    normalized_phone = normalize_lead_phone(payload.get("phone"))
    if website_session is not None:
        candidates = Lead.objects.filter(website_session=website_session)
        if normalized_phone:
            candidates = candidates.filter(phone_normalized=normalized_phone)
        existing = candidates.order_by("-updated_at", "-id").first()
        if existing is not None:
            return existing

    external_id = _text_or_empty(payload.get("external_id"))
    if external_id:
        existing = Lead.objects.filter(external_id=external_id).order_by("-updated_at", "-id").first()
        if existing is not None:
            return existing

    if not normalized_phone:
        return None

    active_match = (
        Lead.objects.filter(phone_normalized=normalized_phone)
        .exclude(status__code__in=("converted", "archived"))
        .order_by("-updated_at", "-id")
        .first()
    )
    if active_match is not None:
        return active_match

    return (
        Lead.objects.filter(phone_normalized=normalized_phone)
        .order_by("-updated_at", "-id")
        .first()
    )


def _request_description(payload: dict) -> str:
    fields = ("topic", "context", "direction", "message")
    parts = [_text_or_empty(payload.get(key)) for key in fields]
    estimate = payload.get("estimate")
    if isinstance(estimate, dict) and all(estimate.get(k) for k in ("operations", "minutes", "percent", "hours")):
        parts.append(
            f"Расчёт посетителя: {estimate['operations']} операций по {estimate['minutes']} мин, "
            f"экономия {estimate['percent']}% ({estimate['hours']} ч в месяц)."
        )
    return "\n".join(dict.fromkeys(filter(None, parts)))


def _merge_duplicate_lead(
    *,
    lead: Lead,
    form_type: str,
    payload: dict,
    source=None,
    created_by=None,
    website_session=None,
    client: Client | None = None,
) -> Lead:
    update_fields = []

    external_id = _text_or_empty(payload.get("external_id"))
    if external_id and lead.external_id != external_id:
        lead.external_id = external_id
        update_fields.append("external_id")

    title = _text_or_empty(payload.get("title")) or f"Лид из формы {form_type}"
    if title and not _text_or_empty(lead.title):
        lead.title = title
        update_fields.append("title")

    name = _text_or_empty(payload.get("name"))
    current_name = _text_or_empty(lead.name)
    if name and (
        not current_name
        or len(current_name.split()) < len(name.split())
    ):
        lead.name = name
        update_fields.append("name")

    phone = _text_or_empty(payload.get("phone"))
    if phone and _text_or_empty(lead.phone) != phone:
        lead.phone = phone
        update_fields.append("phone")

    email = _text_or_empty(payload.get("email"))
    if email and not _text_or_empty(lead.email):
        lead.email = email
        update_fields.append("email")

    company_name = _text_or_empty(payload.get("company"))
    if company_name and not _text_or_empty(lead.company):
        lead.company = company_name
        update_fields.append("company")

    if client is not None and lead.client_id != client.id:
        lead.client = client
        update_fields.append("client")

    if created_by is not None and lead.created_by_id is None:
        lead.created_by = created_by
        update_fields.append("created_by")

    if website_session is not None and lead.website_session_id is None:
        lead.website_session = website_session
        update_fields.append("website_session")

    description = _request_description(payload)
    if description and description not in lead.description.split("\n\n"):
        lead.description = _merge_text_blocks(lead.description, description)
        update_fields.append("description")

    merged_payload = _merge_dicts(getattr(lead, "payload", {}), payload)
    if lead.payload != merged_payload:
        lead.payload = merged_payload
        update_fields.append("payload")

    incoming_utm = payload.get("utm_data") if isinstance(payload.get("utm_data"), dict) else {}
    merged_utm = _merge_dicts(getattr(lead, "utm_data", {}), incoming_utm)
    if lead.utm_data != merged_utm:
        lead.utm_data = merged_utm
        update_fields.append("utm_data")

    effective_primary_source = get_primary_tracking_source(
        website_session,
        source,
        utm_data=merged_utm,
    )
    if effective_primary_source is not None and lead.source_id is None:
        lead.source = effective_primary_source
        update_fields.append("source")

    if update_fields:
        update_fields.append("updated_at")
        lead.save(update_fields=update_fields)

    if website_session is not None:
        if lead.website_session_id in (None, website_session.id):
            sync_lead_tracking_data(lead, website_session, effective_primary_source)
        else:
            actions_to_add = build_tracking_actions(website_session)
            if actions_to_add:
                lead.sources.add(*actions_to_add)

    return lead


@transaction.atomic
def create_lead_from_payload(
    *,
    form_type: str,
    payload: dict,
    source=None,
    created_by=None,
    website_session=None,
) -> Lead:
    effective_primary_source = get_primary_tracking_source(
        website_session,
        source,
        utm_data=payload.get("utm_data") if isinstance(payload.get("utm_data"), dict) else None,
    )
    company_profile = _extract_company_profile(payload)
    company_name = company_profile["name"]
    company_inn = company_profile["inn"]

    client = None
    if company_inn:
        client = Client.objects.filter(inn=company_inn).order_by("id").first()
    if client is None and company_name:
        client = Client.objects.filter(name__iexact=company_name).order_by("id").first()

    if client is None and company_name:
        client = Client.objects.create(
            name=company_name,
            legal_name=company_profile["legal_name"],
            inn=company_inn or None,
            address=company_profile["address"],
            industry=company_profile["industry"],
            okved=company_profile["okved"],
            okveds=company_profile["okveds"],
            source=effective_primary_source,
        )
    elif client is not None:
        update_fields = []
        if effective_primary_source and client.source_id is None:
            client.source = effective_primary_source
            update_fields.append("source")
        if company_name and client.name != company_name:
            client.name = company_name
            update_fields.append("name")
        if company_profile["legal_name"] and client.legal_name != company_profile["legal_name"]:
            client.legal_name = company_profile["legal_name"]
            update_fields.append("legal_name")
        if company_inn and client.inn != company_inn:
            inn_taken = Client.objects.filter(inn=company_inn).exclude(pk=client.pk).exists()
            if not inn_taken:
                client.inn = company_inn
                update_fields.append("inn")
        if company_profile["address"] and client.address != company_profile["address"]:
            client.address = company_profile["address"]
            update_fields.append("address")
        if company_profile["industry"] and client.industry != company_profile["industry"]:
            client.industry = company_profile["industry"]
            update_fields.append("industry")
        if company_profile["okved"] and client.okved != company_profile["okved"]:
            client.okved = company_profile["okved"]
            update_fields.append("okved")
        if company_profile["okveds"] and client.okveds != company_profile["okveds"]:
            client.okveds = company_profile["okveds"]
            update_fields.append("okveds")
        if update_fields:
            update_fields.append("updated_at")
            client.save(update_fields=update_fields)

    if client is not None:
        _upsert_director_contact(client=client, director=company_profile["director"])

    duplicate_lead = _find_duplicate_lead(payload=payload, website_session=website_session)
    if duplicate_lead is not None:
        merged_lead = _merge_duplicate_lead(
            lead=duplicate_lead,
            form_type=form_type,
            payload=payload,
            source=source,
            created_by=created_by,
            website_session=website_session,
            client=client,
        )
        if merged_lead.client_id:
            sync_lead_contact_to_client(lead=merged_lead, client=merged_lead.client)
        return merged_lead

    lead = Lead.objects.create(
        external_id=_text_or_empty(payload.get("external_id")),
        title=(_text_or_empty(payload.get("topic")) or f"Лид из формы {form_type}")[:255],
        description=_request_description(payload),
        name=_text_or_empty(payload.get("name")),
        phone=_text_or_empty(payload.get("phone")),
        email=_text_or_empty(payload.get("email")),
        company=company_name,
        client=client,
        source=effective_primary_source,
        website_session=website_session,
        payload=payload,
        utm_data=payload.get("utm_data") if isinstance(payload.get("utm_data"), dict) else {},
        created_by=created_by,
    )
    if website_session is not None:
        sync_lead_tracking_data(lead, website_session, effective_primary_source)
    if client is not None:
        sync_lead_contact_to_client(lead=lead, client=client)
    return lead


@transaction.atomic
def assign_lead_to_client(*, lead: Lead, client: Client) -> Lead:
    lead.client = client
    if not lead.company:
        lead.company = client.name
    lead.save(update_fields=["client", "company", "updated_at"])
    return lead


@transaction.atomic
def convert_lead_to_deal(
    *,
    lead: Lead,
    client: Client | None = None,
    stage=None,
    amount: Decimal | int | float = 0,
    owner=None,
) -> Deal:
    target_client = client or lead.client
    company_name = (lead.company or "").strip()
    if target_client is None and company_name:
        target_client = Client.objects.create(
            name=company_name,
            source=lead.source,
        )
    try:
        deal = Deal.objects.create(
            title=lead.title or f"Сделка из лида #{lead.id}",
            description=lead.description or "",
            source=lead.source,
            client=target_client,
            lead=lead,
            stage=stage,
            amount=amount,
            currency=getattr(target_client, "currency", "RUB") or "RUB",
            owner=owner,
        )
    except IntegrityError:
        # Backward-compatibility path for instances where DB schema has not
        # yet applied optional deal.client migration.
        if target_client is not None:
            raise
        fallback_name = lead.company or lead.name or lead.title or f"Клиент из лида #{lead.id}"
        target_client = Client.objects.create(name=fallback_name.strip(), source=lead.source)
        deal = Deal.objects.create(
            title=lead.title or f"Сделка из лида #{lead.id}",
            description=lead.description or "",
            source=lead.source,
            client=target_client,
            lead=lead,
            stage=stage,
            amount=amount,
            currency=getattr(target_client, "currency", "RUB") or "RUB",
            owner=owner,
        )
    lead.client = target_client
    lead.converted_at = timezone.now()
    lead.save(update_fields=["client", "converted_at", "updated_at"])
    if target_client is not None:
        sync_lead_contact_to_client(lead=lead, client=target_client)
    if target_client is not None:
        for lead_document in lead.documents.all().order_by("id"):
            if ClientDocument.objects.filter(
                client=target_client,
                original_name=lead_document.original_name,
                uploaded_by=lead_document.uploaded_by,
            ).exists():
                continue
            client_document = ClientDocument(
                client=target_client,
                original_name=lead_document.original_name,
                uploaded_by=lead_document.uploaded_by,
            )
            file_field = getattr(lead_document, "file", None)
            if file_field:
                try:
                    with file_field.open("rb") as source_file:
                        target_name = Path(lead_document.original_name or file_field.name or "document").name
                        client_document.file.save(target_name, File(source_file), save=False)
                except FileNotFoundError:
                    continue
            client_document.save()
    lead_event_log = build_lead_combined_event_log(lead)
    if lead_event_log:
        Deal.objects.filter(pk=deal.pk).update(events=_merge_text_blocks(deal.events, lead_event_log))
    return deal
