// The same submission contract is used by the page, the dialog and the chat.
window.submitBuyesForm = async function (formType, data) {
    const context = document.getElementById('app').dataset.topic;
    let payload = {
        topic: context || 'Бесплатный AI-аудит',
        context,
        page: location.pathname,
        page_url: location.href,
        ...data,
    };
    if (window.BuyesTracker) {
        payload = await window.BuyesTracker.enrichPayload(payload);
    } else {
        const params = [...new URLSearchParams(location.search)];
        payload.utm_data = Object.fromEntries(params.filter(([key]) => key.startsWith('utm_')));
    }
    const token = document.cookie.split('; ').find(item => item.startsWith('csrftoken='));
    const response = await fetch('/send_form', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-CSRFToken': token?.slice('csrftoken='.length) || '',
        },
        credentials: 'same-origin',
        body: JSON.stringify({ form_type: formType, payload }),
    });
    if (!response.ok) throw new Error('submit_failed');
    const result = await response.json();
    if (!result.ok) throw new Error('submit_failed');
    try {
        window.ym?.(106808297, 'reachGoal', 'lead_submitted', { form_type: formType });
    } catch (_) {
        // Counter failures must not make visitors resubmit accepted requests.
    }
    return result;
};
