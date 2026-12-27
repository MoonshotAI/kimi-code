import { randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';

export interface PortRange {
  readonly low: number;
  readonly high: number;
}

const BASE_VARIABLE = 'E2E_WEB_PORT_BASE';
const WEB_PORTS: PortRange = { low: 10_000, high: 31_999 };
const PORTS_PER_WORKER = 10;
const CHROMIUM_RESTRICTED_PORTS: readonly number[] = [10_080];
const IANA_DYNAMIC_PORTS: PortRange = { low: 49_152, high: 65_535 };
const LINUX_DYNAMIC_PORTS = '/proc/sys/net/ipv4/ip_local_port_range';

export function webPortBases(workers: number): number[] {
  const blocks = Math.floor((WEB_PORTS.high + 1 - WEB_PORTS.low) / PORTS_PER_WORKER);
  if (workers > blocks) {
    throw new Error(`${workers} workers need ${workers * PORTS_PER_WORKER} web ports, more than the ${blocks * PORTS_PER_WORKER} from ${WEB_PORTS.low} to ${WEB_PORTS.high}.`);
  }
  const bases: number[] = [];
  for (let block = 0; block + workers <= blocks; block += 1) {
    const low = WEB_PORTS.low + block * PORTS_PER_WORKER;
    const high = low + workers * PORTS_PER_WORKER - 1;
    if (!CHROMIUM_RESTRICTED_PORTS.some((port) => port >= low && port <= high)) bases.push(low);
  }
  return bases;
}

export function chooseWebPortBase(workers: number): void {
  const bases = webPortBases(workers);
  const base = bases.length === 0 ? undefined : bases[randomInt(bases.length)];
  if (base === undefined) {
    throw new Error(`${workers} workers need ${workers * PORTS_PER_WORKER} consecutive web ports from ${WEB_PORTS.low} to ${WEB_PORTS.high} that avoid the ports Chromium refuses to open (${CHROMIUM_RESTRICTED_PORTS.join(', ')}), and there are none.`);
  }
  process.env[BASE_VARIABLE] = String(base);
}

export function workerWebPorts(parallelIndex: number): PortRange {
  const base = Number(process.env[BASE_VARIABLE]);
  if (!Number.isInteger(base)) throw new Error(`${BASE_VARIABLE} is not set; the global setup in playwright.config.ts chooses where the web ports of a run start.`);
  const low = base + parallelIndex * PORTS_PER_WORKER;
  return { low, high: low + PORTS_PER_WORKER - 1 };
}

export function dynamicPorts(): PortRange {
  if (process.platform !== 'linux') return IANA_DYNAMIC_PORTS;
  const [low, high] = readFileSync(LINUX_DYNAMIC_PORTS, 'utf8').trim().split(/\s+/).map(Number);
  if (low === undefined || high === undefined || !Number.isInteger(low) || !Number.isInteger(high)) {
    throw new Error(`${LINUX_DYNAMIC_PORTS} does not hold the two port numbers of the dynamic port range.`);
  }
  return { low, high };
}
