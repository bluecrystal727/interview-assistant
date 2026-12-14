const columns = document.getElementById('interviewColumns');
const panes = [...columns.querySelectorAll(':scope > section')];
const dividers = [...columns.querySelectorAll('.column-divider')];
const widthProperties = ['--captions-width', '--response-width', '--prep-width'];
const paneWidths = () => panes.map(pane => pane.getBoundingClientRect().width);
const minimumWidth = () => Number.parseFloat(getComputedStyle(columns).getPropertyValue('--column-min'));

function updateDividerValues() {
  if (!dividers[0].offsetWidth) return;
  const widths = paneWidths();
  const total = widths.reduce((sum, width) => sum + width, 0);
  const percentage = width => String(Math.round(width / total * 100));
  const min = minimumWidth();
  let preceding = 0;
  dividers.forEach((divider, index) => {
    divider.setAttribute('aria-valuemin', percentage(preceding + min));
    divider.setAttribute('aria-valuemax', percentage(preceding + widths[index] + widths[index + 1] - min));
    preceding += widths[index];
    divider.setAttribute('aria-valuenow', percentage(preceding));
  });
}

function resizeColumns(index, delta, widths) {
  const minimum = minimumWidth();
  const combined = widths[index] + widths[index + 1];
  const left = Math.max(minimum, Math.min(combined - minimum, widths[index] + delta));
  const next = widths.slice();
  next[index] = left;
  next[index + 1] = combined - left;
  const total = next.reduce((sum, width) => sum + width, 0);
  next.forEach((width, position) => {
    columns.style.setProperty(widthProperties[position], `${width / total}fr`);
  });
  updateDividerValues();
}

dividers.forEach((divider, index) => {
  let drag;
  divider.onpointerdown = event => {
    if (drag || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    divider.focus();
    divider.setPointerCapture(event.pointerId);
    drag = { pointer: event.pointerId, start: event.clientX, widths: paneWidths() };
    columns.classList.add('is-resizing');
    divider.classList.add('is-dragging');
  };
  divider.onpointermove = event => {
    if (drag?.pointer === event.pointerId) resizeColumns(index, event.clientX - drag.start, drag.widths);
  };
  divider.onpointerup = divider.onpointercancel = event => {
    if (divider.hasPointerCapture(event.pointerId)) divider.releasePointerCapture(event.pointerId);
  };
  divider.onlostpointercapture = event => {
    if (drag?.pointer !== event.pointerId) return;
    drag = undefined;
    columns.classList.remove('is-resizing');
    divider.classList.remove('is-dragging');
  };
  divider.onkeydown = event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    resizeColumns(index, event.key === 'ArrowLeft' ? -16 : 16, paneWidths());
  };
});

new ResizeObserver(updateDividerValues).observe(columns);
