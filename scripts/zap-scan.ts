import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * FreeStack ZAP scan script.
 *
 * Launch ZAP in daemon mode, run spider + active scan against a target URL,
 * generate HTML/JSON reports, and fail on alerts above a configurable risk threshold.
 *
 * Usage:
 *   npx tsx scripts/zap-scan.ts [options]
 *
 * Environment variables:
 *   ZAP_TARGET_URL      Target URL to scan (default: http://localhost:3000)
 *   ZAP_PORT            Port ZAP listens on (default: 8090)
 *   ZAP_FAIL_ON_RISK    high | medium | low | none (default: medium)
 *   ZAP_SCAN_TIMEOUT    Scan timeout in minutes (default: 15)
 *   ZAP_DIR             Directory containing zap.sh/zap.bat (default: ./tools/zap)
 *   ZAP_DOWNLOAD_URL    Direct URL to a ZAP Linux tarball to download if ZAP_DIR is empty
 *   ZAP_OUTPUT_DIR      Directory for reports (default: ./zap-reports)
 */

const ZAP_TARGET_URL = process.env.ZAP_TARGET_URL || 'http://localhost:3000';
const ZAP_PORT = Number(process.env.ZAP_PORT || 8090);
const ZAP_FAIL_ON_RISK = (process.env.ZAP_FAIL_ON_RISK || 'medium') as
  | 'high'
  | 'medium'
  | 'low'
  | 'none';
const ZAP_SCAN_TIMEOUT_MINUTES = Number(process.env.ZAP_SCAN_TIMEOUT || 15);
const ZAP_DIR = process.env.ZAP_DIR || path.resolve('tools/zap');
const ZAP_DOWNLOAD_URL = process.env.ZAP_DOWNLOAD_URL;
const ZAP_OUTPUT_DIR = process.env.ZAP_OUTPUT_DIR || path.resolve('zap-reports');

const RANK_ORDER: Record<string, number> = {
  informational: 0,
  low: 1,
  medium: 2,
  high: 3,
};

const isWindows = process.platform === 'win32';
const zapExec = isWindows ? 'zap.bat' : 'zap.sh';

function log(msg: string) {
  console.log(`[zap-scan] ${msg}`);
}

function fail(msg: string): never {
  console.error(`[zap-scan] ERROR: ${msg}`);
  process.exit(1);
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) {
    fail(`ZAP API request failed: ${res.status} ${res.statusText} for ${url}`);
  }
  return res.json();
}

async function waitForZapReady(maxSeconds: number): Promise<void> {
  const deadline = Date.now() + maxSeconds * 1000;
  let lastErr: string | null = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${ZAP_PORT}/JSON/core/view/version/`, {
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const data = (await res.json()) as { version?: string };
        if (data.version) {
          log(`ZAP is ready on port ${ZAP_PORT} (version ${data.version})`);
          return;
        }
      }
    } catch (e) {
      lastErr = String(e);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  fail(`ZAP did not become ready on port ${ZAP_PORT} within ${maxSeconds}s (last error: ${lastErr})`);
}

function downloadZap(url: string, dest: string): void {
  log(`Downloading ZAP from ${url} ...`);
  try {
    execSync(`curl -L --fail --retry 3 --connect-timeout 30 -o "${dest}" "${url}"`, {
      stdio: 'pipe',
    });
    log(`ZAP downloaded to ${dest}`);
  } catch (e) {
    fail(`Failed to download ZAP from ${url}: ${e}`);
  }
}

function extractZap(archive: string, destDir: string): void {
  log(`Extracting ZAP to ${destDir} ...`);
  fs.mkdirSync(destDir, { recursive: true });
  const ext = path.extname(archive).toLowerCase();
  try {
    if (ext === '.gz' || archive.endsWith('.tar.gz')) {
      execSync(`tar -xzf "${archive}" -C "${destDir}" --strip-components=1`, {
        stdio: 'pipe',
      });
    } else if (ext === '.zip') {
      execSync(`unzip -o "${archive}" -d "${destDir}"`, { stdio: 'pipe' });
    } else {
      fail(`Unsupported ZAP archive type: ${archive}`);
    }
  } catch (e) {
    fail(`Failed to extract ZAP archive: ${e}`);
  }
  log(`ZAP extracted to ${destDir}`);
}

function ensureZapInstalled(): string {
  const zapScript = path.join(ZAP_DIR, zapExec);
  if (fs.existsSync(zapScript)) {
    log(`Using ZAP at ${ZAP_DIR}`);
    return zapScript;
  }

  if (!ZAP_DOWNLOAD_URL) {
    fail(
      `ZAP not found at ${ZAP_DIR} and ZAP_DOWNLOAD_URL is not set. ` +
        'Either place a ZAP distribution in tools/zap or set ZAP_DOWNLOAD_URL to a ZAP tarball URL.'
    );
  }

  const archive = path.join(ZAP_OUTPUT_DIR, 'zap-download' + (ZAP_DOWNLOAD_URL.endsWith('.zip') ? '.zip' : '.tar.gz'));
  fs.mkdirSync(ZAP_OUTPUT_DIR, { recursive: true });
  downloadZap(ZAP_DOWNLOAD_URL, archive);
  extractZap(archive, ZAP_DIR);

  const extracted = path.join(ZAP_DIR, zapExec);
  if (!fs.existsSync(extracted)) {
    fail(`ZAP executable ${zapExec} not found after extraction. Check the archive structure.`);
  }
  return extracted;
}

async function zapApi(pathOrUrl: string): Promise<unknown> {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : `http://127.0.0.1:${ZAP_PORT}${pathOrUrl}`;
  return fetchJson(url);
}

async function zapPost(apiPath: string, body = ''): Promise<unknown> {
  const url = `http://127.0.0.1:${ZAP_PORT}${apiPath}`;
  const res = await fetch(url, {
    method: 'POST',
    // ZAP rejects POST requests that do not declare a form content type, even when
    // the request has no parameters (for example the shutdown call).
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    fail(`ZAP POST ${apiPath} failed: ${res.status} ${res.statusText} ${text}`);
  }
  return res.json();
}

async function pollStatus(endpoint: string, label: string, timeoutMinutes: number): Promise<void> {
  const deadline = Date.now() + timeoutMinutes * 60 * 1000;
  while (Date.now() < deadline) {
    try {
      const status = (await zapApi(endpoint)) as { status?: string };
      const pct = Number(status.status);
      if (!Number.isNaN(pct) && pct >= 100) {
        log(`${label} completed`);
        return;
      }
      log(`${label} progress: ${status.status ?? 'unknown'}%`);
    } catch {
      // ignore transient fetch errors while ZAP processes
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  fail(`${label} did not complete within ${timeoutMinutes} minutes`);
}

interface ZapAlert {
  risk: string;
  name: string;
  url: string;
  description?: string;
  alertRef?: string;
}

async function getAlerts(): Promise<ZapAlert[]> {
  // The API caps a page at 1,000 alerts. Scans regularly produce more than that, so
  // page through every alert before evaluating the risk threshold.
  const pageSize = 1000;
  const maxAlerts = 50000;
  const alerts: ZapAlert[] = [];

  for (let start = 0; start < maxAlerts; start += pageSize) {
    const data = (await zapApi(
      `/JSON/alert/view/alerts/?start=${start}&count=${pageSize}&baseurl=${encodeURIComponent(ZAP_TARGET_URL)}`
    )) as { alerts?: ZapAlert[] };
    const page = data.alerts ?? [];
    alerts.push(...page);
    if (page.length < pageSize) {
      break;
    }
  }

  return alerts;
}

async function generateReports(): Promise<void> {
  fs.mkdirSync(ZAP_OUTPUT_DIR, { recursive: true });

  // HTML report
  try {
    const htmlRes = await fetch(`http://127.0.0.1:${ZAP_PORT}/OTHER/core/other/htmlreport/`);
    if (htmlRes.ok) {
      const html = await htmlRes.text();
      fs.writeFileSync(path.join(ZAP_OUTPUT_DIR, 'zap-report.html'), html);
      log('HTML report written to zap-reports/zap-report.html');
    }
  } catch (e) {
    log(`Warning: could not generate HTML report: ${e}`);
  }

  // JSON alerts
  try {
    const alerts = await getAlerts();
    fs.writeFileSync(
      path.join(ZAP_OUTPUT_DIR, 'zap-alerts.json'),
      JSON.stringify(alerts, null, 2)
    );
    log(`JSON alerts written to zap-reports/zap-alerts.json (${alerts.length} alerts)`);
  } catch (e) {
    log(`Warning: could not write JSON alerts: ${e}`);
  }
}

async function main(): Promise<void> {
  console.log('=== FreeStack ZAP Security Scan ===');
  log(`Target: ${ZAP_TARGET_URL}`);
  log(`ZAP port: ${ZAP_PORT}`);
  log(`Fail on risk: ${ZAP_FAIL_ON_RISK}`);
  log(`Scan timeout: ${ZAP_SCAN_TIMEOUT_MINUTES} min`);

  // 1. Ensure ZAP is installed
  const zapScript = ensureZapInstalled();

  // 2. Start ZAP daemon
  log('Starting ZAP daemon...');
  const zapArgs = [
    '-daemon',
    '-port',
    String(ZAP_PORT),
    '-host',
    '127.0.0.1',
    '-config',
    'api.disablekey=true',
    '-config',
    'api.additionalUrls=.*',
  ];
  const zapProc = spawn(zapScript, zapArgs, {
    cwd: ZAP_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
    // Windows cannot spawn a .bat file without a shell.
    shell: isWindows,
  });

  zapProc.stdout?.on('data', (d) => log(`zap: ${d.toString().trim()}`));
  zapProc.stderr?.on('data', (d) => log(`zap err: ${d.toString().trim()}`));

  let zapExited = false;
  zapProc.on('exit', (code) => {
    zapExited = true;
    log(`ZAP process exited with code ${code}`);
  });

  try {
    // Wait for ZAP to be ready. Startup can take well over a minute when ZAP's
    // update check has to time out behind a proxy.
    await waitForZapReady(180);

    // 3. Spider scan
    log('Starting spider scan...');
    await zapPost(
      '/JSON/spider/action/scan/',
      new URLSearchParams({
        url: ZAP_TARGET_URL,
        recurse: 'true',
        maxChildren: '10',
      }).toString()
    );
    await pollStatus('/JSON/spider/view/status/', 'Spider', ZAP_SCAN_TIMEOUT_MINUTES);

    // 4. Active scan
    log('Starting active scan...');
    await zapPost(
      '/JSON/ascan/action/scan/',
      new URLSearchParams({
        url: ZAP_TARGET_URL,
        recurse: 'true',
        scanPolicyName: 'Default Policy',
      }).toString()
    );
    await pollStatus('/JSON/ascan/view/status/', 'Active scan', ZAP_SCAN_TIMEOUT_MINUTES);

    // 5. Retrieve alerts
    const alerts = await getAlerts();
    log(`Retrieved ${alerts.length} alerts`);

    // 6. Generate reports
    await generateReports();

    // 7. Summarize by risk
    const byRisk: Record<string, number> = {};
    for (const a of alerts) {
      byRisk[a.risk] = (byRisk[a.risk] || 0) + 1;
    }
    console.log('\n=== ZAP Scan Results ===');
    for (const risk of ['high', 'medium', 'low', 'informational']) {
      if (byRisk[risk]) {
        console.log(`  ${risk.toUpperCase()}: ${byRisk[risk]}`);
      }
    }
    console.log(`  Total: ${alerts.length}`);

    if (alerts.length > 0) {
      console.log('\nAlert details:');
      for (const a of alerts.slice(0, 20)) {
        console.log(`  - [${a.risk}] ${a.name} — ${a.url}`);
      }
      if (alerts.length > 20) {
        console.log(`  ... and ${alerts.length - 20} more`);
      }
    }

    // 8. Fail if risk threshold exceeded
    const threshold = RANK_ORDER[ZAP_FAIL_ON_RISK];
    // A local scan can only reach the app over HTTP because TLS is terminated by the
    // hosting platform in front of it. "HTTP Only Site" is therefore expected for
    // loopback targets and is not an application regression; production serves HTTPS,
    // sends HSTS, and redirects forwarded HTTP requests (covered by server tests).
    const isLoopbackTarget = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(
      ZAP_TARGET_URL
    );
    const isIgnoredLocalAlert = (alert: ZapAlert) =>
      isLoopbackTarget && (alert.alertRef === '10106' || alert.name === 'HTTP Only Site');
    const ignoredLocalAlerts = alerts.filter(isIgnoredLocalAlert);
    if (ignoredLocalAlerts.length > 0) {
      log(
        `Ignoring ${ignoredLocalAlerts.length} "HTTP Only Site" alert(s) for the loopback target ` +
          '(TLS terminates at the edge).'
      );
    }

    const failing = alerts.filter(
      (a) => !isIgnoredLocalAlert(a) && RANK_ORDER[a.risk.toLowerCase()] >= threshold
    );
    if (failing.length > 0) {
      fail(
        `ZAP scan found ${failing.length} alert(s) at or above ${ZAP_FAIL_ON_RISK} risk. ` +
          `See zap-reports/zap-report.html for details.`
      );
    }

    console.log('\n[zap-scan] NO BLOCKING SECURITY ALERTS FOUND.');
  } finally {
    // Shutdown ZAP
    try {
      await zapPost('/JSON/core/action/shutdown/');
    } catch {
      // ignore
    }
    if (!zapExited) {
      zapProc.kill('SIGTERM');
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
