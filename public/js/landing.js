// Landing page: adapts CTAs to the deployment (demo available? signed in? sales email?).
(async () => {
  // Old app links (/#/requests…) now live under /app.
  if (location.hash.startsWith('#/')) { location.replace(`/app${location.hash}`); return; }

  document.querySelectorAll('[data-year]').forEach((el) => { el.textContent = String(new Date().getFullYear()); });

  let cfg = {};
  try { cfg = await (await fetch('/api/config', { credentials: 'same-origin' })).json(); } catch { /* defaults */ }

  if (cfg.demo) document.querySelectorAll('[data-demo]').forEach((el) => { el.hidden = false; });

  if (cfg.signedIn) {
    document.querySelectorAll('[data-signin]').forEach((el) => { el.textContent = 'Open dashboard'; });
    document.querySelectorAll('.nav [data-trial]').forEach((el) => { el.textContent = 'Go to dashboard'; el.href = '/app'; });
  }

  if (cfg.signup === false) {
    document.querySelectorAll('[data-trial]').forEach((el) => { el.textContent = 'Request access'; });
  }

  // "Talk to sales" opens an email when CONTACT_EMAIL is configured; otherwise it goes to sign-up.
  if (cfg.contact) {
    document.querySelectorAll('[data-sales]').forEach((el) => {
      const subject = `UrbanPulse enquiry: ${el.dataset.sales}`;
      el.href = `mailto:${cfg.contact}?subject=${encodeURIComponent(subject)}`;
    });
  } else {
    document.querySelectorAll('[data-sales]').forEach((el) => {
      if (el.hasAttribute('data-sales-text') || el.closest('.cta-band')) el.hidden = true;
      else el.textContent = 'Start free trial';
    });
  }
})();
