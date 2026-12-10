// A presentation-only tour of the actual code. File contents and versions are never changed here.
export function createCodeTour(element, button, { suspended = () => false } = {}) {
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let enabled = !motion.matches, pauseUntil = 0, direction = 1, horizontal = 1, row = 0, highlighted = null;
  const updateButton = () => {
    button.textContent = enabled ? 'Auto scroll' : 'Scroll paused';
    button.setAttribute('aria-pressed', String(enabled));
    button.title = 'Tour the current file every 3.5 seconds. Scrolling or selecting text pauses the tour.';
  };
  function tick() {
    if (!enabled || document.hidden || suspended() || performance.now() < pauseUntil || !element.getClientRects().length) return;
    const selection = getSelection();
    if (selection && !selection.isCollapsed && element.contains(selection.anchorNode)) return;
    const maxTop = Math.max(0, element.scrollHeight - element.clientHeight);
    const maxLeft = Math.max(0, element.scrollWidth - element.clientWidth);
    if (element.scrollTop >= maxTop - 1) direction = -1;
    if (element.scrollTop <= 1) direction = 1;
    if (element.scrollLeft >= maxLeft - 1) horizontal = -1;
    if (element.scrollLeft <= 1) horizontal = 1;
    const top = Math.max(0, Math.min(maxTop, element.scrollTop + direction * element.clientHeight * .62));
    const left = maxTop ? 0 : Math.max(0, Math.min(maxLeft, element.scrollLeft + horizontal * element.clientWidth * .55));
    element.scrollTo({ top, left, behavior: motion.matches ? 'auto' : 'smooth' });
    highlighted?.classList.remove('tour-focus');
    const rows = [...element.querySelectorAll('.ln')];
    if (rows.length) {
      row = (row + Math.max(1, Math.floor(element.clientHeight / 36))) % rows.length;
      highlighted = rows.find(line => line.offsetTop >= top + 24) || rows[row];
      highlighted.classList.add('tour-focus');
    }
  }
  let timer = setInterval(tick, 3500);
  const manual = () => { pauseUntil = performance.now() + 10000; };
  const toggle = () => { enabled = !enabled; pauseUntil = 0; updateButton(); };
  const reduceMotion = () => { if (motion.matches) { enabled = false; updateButton(); } };
  const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  for (const event of events) element.addEventListener(event, manual, { passive: true });
  button.addEventListener('click', toggle);
  motion.addEventListener('change', reduceMotion);
  updateButton();
  return {
    reset() { direction = 1; horizontal = 1; row = 0; clearInterval(timer); timer = setInterval(tick, 3500); },
    destroy() {
      clearInterval(timer);
      for (const event of events) element.removeEventListener(event, manual);
      button.removeEventListener('click', toggle);
      motion.removeEventListener('change', reduceMotion);
    },
  };
}
