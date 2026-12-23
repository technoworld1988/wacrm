/* WCRM Connector: tell the shop about this checkout only after the
 * shopper ticks the WhatsApp box. Works on classic and block checkout. */
(function () {
  var cfg = window.wcrmCheckout;
  if (!cfg) return;
  var timer = null;
  var last = '';
  var sentOptIn = false;

  function val(ids) {
    for (var i = 0; i < ids.length; i++) {
      var el = document.getElementById(ids[i]);
      if (el && el.value && el.value.trim()) return el.value.trim();
    }
    return '';
  }
  function box() {
    return (
      document.getElementById('billing_wcrm_optin') ||
      document.getElementById('contact-wcrm-whatsapp-optin') ||
      document.querySelector('input[type="checkbox"][id*="wcrm"]')
    );
  }
  function send() {
    var b = box();
    var on = !!(b && b.checked);
    if (!on && !sentOptIn) return; // never ticked: send nothing
    var data = {
      nonce: cfg.nonce,
      optin: on ? '1' : '0',
      phone: on ? val(['billing_phone', 'shipping-phone', 'billing-phone', 'shipping_phone']) : '',
      name: on
        ? [val(['billing_first_name', 'shipping-first_name', 'billing-first_name']), val(['billing_last_name', 'shipping-last_name', 'billing-last_name'])].join(' ').trim()
        : '',
      email: on ? val(['billing_email', 'email']) : '',
      country: on ? val(['billing_country', 'shipping-country', 'billing-country']) : ''
    };
    if (on && data.phone.replace(/\D/g, '').length < 7) return;
    var key = JSON.stringify(data);
    if (key === last) return;
    last = key;
    sentOptIn = on;
    fetch(cfg.url, { method: 'POST', credentials: 'same-origin', body: new URLSearchParams(data) }).catch(function () {});
  }
  function later() {
    clearTimeout(timer);
    timer = setTimeout(send, 1500);
  }
  document.addEventListener('change', later, true);
  document.addEventListener('focusout', later, true);
})();
