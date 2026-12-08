(() => {
  const panel = document.querySelector('[data-product-support]');
  if (!panel) return;
  const form = document.createElement('form');
  form.hidden = true;
  form.innerHTML = `
    <h2>Report an app issue</h2>
    <p>Your report goes to the private issue queue. The app adds this screen, build and your role. Leave out manuscript text and contact details.</p>
    <label>What happened? <textarea name="description" rows="4" maxlength="2000" required></textarea></label>
    <button type="button" data-capture hidden>Capture a screen or window</button>
    <label>Choose a screenshot (optional) <input type="file" accept="image/png,image/jpeg,image/webp"></label>
    <div data-screenshot hidden>
      <p>Review the image. Drag to cover private details, or remove the image.</p>
      <canvas role="img" aria-label="Screenshot preview with any redactions applied"></canvas>
      <button type="button" data-remove>Remove screenshot</button>
      <label class="support-consent"><input type="checkbox" name="share"> Include this reviewed screenshot</label>
    </div>
    <button type="submit">Send private report</button>
    <p role="status"></p>`;
  panel.append(form);
  const build = document.querySelector('[data-product-version]');
  const button = form.querySelector('button[type="submit"]');
  const file = form.querySelector('input[type="file"]');
  const screenshot = form.querySelector('[data-screenshot]');
  const status = form.querySelector('[role="status"]');
  const capture = form.querySelector('[data-capture]');
  const canvas = form.querySelector('canvas');
  const ctx = canvas.getContext('2d');
  let image;
  let start;
  let marks = [];
  let requestId;
  let pendingPayload;
  let fileSelection = 0;

  function redraw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#111';
    for (const [x, y, width, height] of marks) ctx.fillRect(x, y, width, height);
  }

  function removeScreenshot() {
    fileSelection += 1;
    image?.close();
    image = undefined;
    marks = [];
    start = undefined;
    canvas.width = 0;
    file.value = '';
    form.elements.share.checked = false;
    screenshot.hidden = true;
  }

  function showScreenshot(decoded) {
    image?.close();
    image = decoded;
    const scale = Math.min(1, 1024 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    marks = [];
    start = undefined;
    form.elements.share.checked = false;
    redraw();
    screenshot.hidden = false;
    status.textContent = '';
  }

  file.addEventListener('change', async () => {
    const selected = file.files[0];
    const selection = ++fileSelection;
    screenshot.hidden = true;
    image?.close();
    image = undefined;
    form.elements.share.checked = false;
    if (!selected) { button.disabled = false; return; }
    button.disabled = true;
    try {
      if (selected.size > 5_000_000) throw new Error();
      const decoded = await createImageBitmap(selected);
      if (selection !== fileSelection) { decoded.close(); return; }
      showScreenshot(decoded);
    } catch {
      status.textContent = 'Choose a readable PNG, JPEG or WebP image under 5 MB.';
    } finally {
      if (selection === fileSelection) button.disabled = false;
    }
  });

  if (navigator.mediaDevices?.getDisplayMedia) {
    capture.hidden = false;
    capture.addEventListener('click', async () => {
      const selection = ++fileSelection;
      const video = document.createElement('video');
      video.muted = true;
      let stream;
      capture.disabled = true;
      button.disabled = true;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
        video.srcObject = stream;
        await video.play();
        const decoded = await createImageBitmap(video);
        if (selection !== fileSelection) { decoded.close(); return; }
        file.value = '';
        showScreenshot(decoded);
      } catch {
        if (selection === fileSelection) status.textContent = 'Capture was unavailable. You can choose an existing screenshot instead.';
      } finally {
        stream?.getTracks().forEach(track => track.stop());
        video.srcObject = null;
        capture.disabled = false;
        if (selection === fileSelection) button.disabled = false;
      }
    });
  }

  function position(event) {
    const rect = canvas.getBoundingClientRect();
    return [(event.clientX - rect.left) * canvas.width / rect.width,
      (event.clientY - rect.top) * canvas.height / rect.height];
  }
  canvas.addEventListener('pointerdown', event => {
    canvas.setPointerCapture(event.pointerId);
    start = position(event);
  });
  canvas.addEventListener('pointerup', event => {
    if (!start || !image) return;
    const [x, y] = position(event);
    marks.push([Math.min(start[0], x), Math.min(start[1], y), Math.abs(start[0] - x), Math.abs(start[1] - y)]);
    start = undefined;
    form.elements.share.checked = false;
    redraw();
  });
  canvas.addEventListener('pointercancel', () => { start = undefined; });
  form.querySelector('[data-remove]').addEventListener('click', () => {
    removeScreenshot();
    file.focus();
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const description = form.elements.description.value.trim();
    if (!description) {
      status.textContent = 'Describe what happened.';
      form.elements.description.focus();
      return;
    }
    const data = { description, route: panel.dataset.productSupport };
    if (image && form.elements.share.checked) {
      data.screenshot = canvas.toDataURL('image/png').split(',')[1];
      if (!data.screenshot || data.screenshot.length > 180_000) {
        status.textContent = 'The reviewed screenshot is too large. Choose a smaller crop or send the report without it.';
        return;
      }
      data.shareScreenshot = true;
    }
    const payload = JSON.stringify(data);
    if (pendingPayload !== payload) requestId = crypto.randomUUID();
    pendingPayload = payload;
    button.disabled = true;
    status.textContent = 'Sending report…';
    try {
      const response = await fetch('/api/product-issues', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...data, id: requestId }),
      });
      if (!response.ok) throw new Error();
      form.reset();
      removeScreenshot();
      pendingPayload = undefined;
      status.textContent = 'Report saved privately.';
    } catch {
      status.textContent = 'The report could not be sent. Your description is still here. Try again.';
    } finally { button.disabled = false; }
  });

  function reviewReports() {
    const review = document.createElement('details');
    review.innerHTML = '<summary>Review private issue reports</summary><p role="status"></p><ul></ul>';
    panel.append(review);
    review.addEventListener('toggle', async () => {
      if (!review.open) return;
      const message = review.querySelector('[role="status"]');
      const list = review.querySelector('ul');
      list.replaceChildren();
      message.textContent = 'Loading reports…';
      try {
        const response = await fetch('/api/product-issues');
        if (!response.ok) throw new Error();
        const { items } = await response.json();
        for (const item of items) {
          const entry = document.createElement('li');
          const detail = document.createElement('p');
          detail.textContent = item.description;
          const metadata = document.createElement('small');
          metadata.textContent = `${item.route} · ${item.version} · ${item.role} · ${new Date(item.createdAt).toLocaleString()}`;
          entry.append(detail, metadata);
          if (item.hasScreenshot) {
            const link = document.createElement('a');
            link.href = `/api/product-issues/${encodeURIComponent(item.id)}/screenshot`;
            link.textContent = 'View shared screenshot';
            entry.append(link);
          }
          list.append(entry);
        }
        message.textContent = items.length ? 'Showing up to 25 recent reports.' : 'No issue reports yet.';
      } catch { message.textContent = 'The private issue queue could not be loaded.'; }
    });
  }

  fetch('/api/product-info').then(async response => {
    if (!response.ok) throw new Error();
    const info = await response.json();
    build.textContent = `Build ${info.version}`;
    form.hidden = false;
    if (info.canReviewIssues) reviewReports();
  }).catch(() => { build.textContent = 'Build unavailable. Static help remains available.'; });
})();
