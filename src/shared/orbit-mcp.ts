/**
 * Identify the York IE Orbit MCP connector.
 * Connected shape: name "Orbit", type streamable-http,
 * URL https://orbit.yorkdevs.link/mcp.
 * Product brand is Orbit; the npm / internal name is throughline.
 * Matter radar bands (now / today / week) are unrelated.
 */

export function isOrbitMcpServerConfig(server: {
  name?: string;
  url?: string;
  args?: string[];
}): boolean {
  const nameKey = (server.name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (nameKey === 'orbit' || nameKey === 'yorkieorbit' || nameKey === 'throughline') {
    return true;
  }

  const blob = [server.url, ...(server.args ?? [])].filter(Boolean).join('\n');
  if (/orbit\.yorkdevs\.link/i.test(blob)) return true;
  if (/(^|[^a-z])throughline([^a-z]|$)/i.test(blob)) return true;
  return false;
}
