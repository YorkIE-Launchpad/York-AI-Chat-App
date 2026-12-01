import { describe, expect, it } from 'vitest';
import { isOrbitMcpServerConfig } from '../src/shared/orbit-mcp';

describe('isOrbitMcpServerConfig', () => {
  it('matches Orbit and throughline servers', () => {
    expect(isOrbitMcpServerConfig({ name: 'Orbit' })).toBe(true);
    expect(isOrbitMcpServerConfig({ name: 'York IE Orbit' })).toBe(true);
    expect(isOrbitMcpServerConfig({ name: 'throughline' })).toBe(true);
    expect(isOrbitMcpServerConfig({ name: 'Orbit', url: 'https://orbit.yorkdevs.link/mcp' })).toBe(
      true
    );
    expect(isOrbitMcpServerConfig({ name: 'Custom', url: 'https://orbit.yorkdevs.link/mcp' })).toBe(
      true
    );
    expect(
      isOrbitMcpServerConfig({
        name: 'remote',
        args: ['mcp-remote', 'https://orbit.yorkdevs.link/mcp'],
      })
    ).toBe(true);
  });

  it('does not match other York connectors or the Matter radar', () => {
    expect(
      isOrbitMcpServerConfig({ name: 'York IE HUB', url: 'https://mcp.hub.yorkdevs.link/mcp' })
    ).toBe(false);
    expect(
      isOrbitMcpServerConfig({ name: 'R&D Launchpad', url: 'https://launchpad.yorkdevs.link/mcp' })
    ).toBe(false);
    expect(isOrbitMcpServerConfig({ name: 'Matter' })).toBe(false);
  });
});
