import os from 'node:os';

const VIRTUAL_ADAPTER_RE =
  /vethernet|hyper-v|wsl|vmware|vmnet|virtualbox|vbox|docker|tailscale|zerotier|hamachi|clash|mihomo|wintun|utun|\btun\b|\btap\b|loopback|npcap|bluetooth|vpn/i;
const PHYSICAL_ADAPTER_RE =
  /wi-?fi|wlan|ethernet|以太网|无线|本地连接|^(en|eth|wl)\d+/i;

/**
 * Classifies an IPv4 address for LAN suitability.
 *
 * Prioritizes standard RFC 1918 private LAN ranges ahead of link-local or
 * virtual tunnel subnets because local players typically share a home or office
 * router subnet.
 *
 * @param {string} address IPv4 address string.
 * @return {number} Base subnet score (higher is better).
 */
function scoreIpv4Subnet(address) {
  const parts = String(address).split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return -100;
  }
  const [a, b] = parts;
  if (a === 192 && b === 168) {
    return 100;
  }
  if (a === 10) {
    return 90;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return 80;
  }
  if (a === 169 && b === 254) {
    return 5;
  }
  if (a === 127) {
    return -100;
  }
  return 30;
}

/**
 * Scores a network interface candidate so physical LAN adapters rank ahead of
 * virtual bridges (WSL, Hyper-V, VMware, Docker, VPN tunnels).
 *
 * @param {string} adapterName OS interface name.
 * @param {string} address IPv4 address.
 * @return {number} Combined priority score.
 */
function scoreInterface(adapterName, address) {
  let score = scoreIpv4Subnet(address);
  const name = String(adapterName || '');
  const isVirtual = VIRTUAL_ADAPTER_RE.test(name);
  if (isVirtual) {
    score -= 60;
  } else if (PHYSICAL_ADAPTER_RE.test(name)) {
    score += 20;
  }
  return score;
}

/**
 * Discovers LAN URLs for the Tank Cricket Arena server.
 *
 * Scans OS network interfaces (or an injected map for unit tests), excludes
 * loopback and non-IPv4 entries, ranks RFC 1918 physical LAN addresses first,
 * and falls back to `127.0.0.1` when offline.
 *
 * @param {number} [port=3000] Listening TCP port.
 * @param {Record<string, Array<object>>} [networkInterfaces] Optional interface map override.
 * @return {{ primaryUrl: string, arenaUrl: string, allUrls: string[], port: number }} LAN discovery info.
 */
export function getLanInfo(port = 3000, networkInterfaces = os.networkInterfaces()) {
  const resolvedPort = Number.isInteger(Number(port)) && Number(port) > 0 ? Number(port) : 3000;
  const candidatesByIp = new Map();

  for (const [adapterName, entries] of Object.entries(networkInterfaces || {})) {
    if (!Array.isArray(entries)) {
      continue;
    }
    for (const entry of entries) {
      if (!entry) {
        continue;
      }
      const isIpv4 = entry.family === 'IPv4' || entry.family === 4;
      if (!isIpv4 || entry.internal || !entry.address) {
        continue;
      }
      const score = scoreInterface(adapterName, entry.address);
      if (score < 0) {
        continue;
      }
      const existing = candidatesByIp.get(entry.address);
      if (!existing || score > existing.score) {
        candidatesByIp.set(entry.address, {
          address: entry.address,
          adapterName,
          score,
        });
      }
    }
  }

  const ranked = Array.from(candidatesByIp.values()).sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return a.address.localeCompare(b.address);
  });

  const allUrls = ranked.map((item) => `http://${item.address}:${resolvedPort}`);
  if (allUrls.length === 0) {
    allUrls.push(`http://127.0.0.1:${resolvedPort}`);
  }

  const primaryUrl = allUrls[0];
  return {
    primaryUrl,
    arenaUrl: `${primaryUrl}/arena`,
    allUrls,
    port: resolvedPort,
  };
}
