export const issueBodyLimit = 200_000;
export const issueId = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);

export function validateIssue(body, routes) {
  if (!body || !issueId(body.id) || !routes.includes(body.route) ||
      typeof body.description !== 'string' || !body.description.trim() || body.description.length > 2000) return;
  const screenshot = body.screenshot ?? null;
  if (screenshot !== null) {
    if (body.shareScreenshot !== true || typeof screenshot !== 'string' || screenshot.length > 180_000 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(screenshot)) return;
    try {
      const bytes = atob(screenshot);
      if (bytes.slice(0, 8) !== '\x89PNG\r\n\x1a\n' || bytes.slice(12, 16) !== 'IHDR') return;
      const dimensions = Uint8Array.from(bytes.slice(16, 24), char => char.charCodeAt(0));
      const view = new DataView(dimensions.buffer);
      if (dimensions.length !== 8 || [view.getUint32(0), view.getUint32(4)].some(size => !size || size > 1024)) return;
    } catch { return; }
  }
  return { id: body.id, route: body.route, description: body.description.trim(), screenshot };
}
