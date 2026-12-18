// Keeps an open bill page up to date: reloads every 30 seconds, but never while the customer is
// typing, has the problem form open, or has the tab in the background.
setInterval(() => {
  const a = document.activeElement;
  if (document.hidden || (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) || document.querySelector('details[open]')) return;
  location.reload();
}, 30000);
