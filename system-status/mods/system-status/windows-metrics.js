import { clamp, networkRates, valid } from "./metrics.js";

export const WINDOWS_STATUS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
function Read-Network {
  foreach ($adapter in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
    if ($adapter.NetworkInterfaceType -eq 'Loopback' -or $adapter.OperationalStatus -ne 'Up') { continue }
    try {
      $stats = $adapter.GetIPStatistics()
      [pscustomobject]@{ name = $adapter.Name; rx = $stats.BytesReceived; tx = $stats.BytesSent }
    } catch {}
  }
}
$timer = [Diagnostics.Stopwatch]::StartNew()
$before = @(Read-Network | Select-Object -First 96)
$beforeAt = $timer.ElapsedMilliseconds
try { $os = Get-CimInstance Win32_OperatingSystem } catch { $os = $null }
try {
  $cpu = @(Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor |
    Select-Object -Property Name, PercentProcessorTime -First 256)
} catch { $cpu = @() }
try {
  $disk = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType = 3' |
    Select-Object -Property DeviceID, FileSystem, Size, FreeSpace)
} catch { $disk = @() }
try {
  $pages = @(Get-CimInstance Win32_PageFileUsage | Select-Object AllocatedBaseSize, CurrentUsage)
} catch { $pages = $null }
try {
  $processes = @(Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 5 -Property Id, ProcessName, WorkingSet64)
} catch { $processes = @() }
$remaining = 1000 - ($timer.ElapsedMilliseconds - $beforeAt)
if ($remaining -gt 0) { Start-Sleep -Milliseconds $remaining }
$after = @(Read-Network | Select-Object -First 96)
$elapsed = $timer.ElapsedMilliseconds - $beforeAt
$uptime = if ($null -ne $os.LastBootUpTime) { ((Get-Date) - $os.LastBootUpTime).TotalSeconds } else { $null }
$data = @{
  os = $os.Caption; version = $os.Version; uptime = $uptime
  totalKiB = $os.TotalVisibleMemorySize; availableKiB = $os.FreePhysicalMemory
  cpu = $cpu; disk = $disk; pages = $pages; processes = $processes
  net0 = $before; net1 = $after; elapsed = $elapsed
}
$json = ConvertTo-Json -InputObject $data -Depth 4 -Compress
$bytes = [Text.Encoding]::UTF8.GetBytes($json)
if ($bytes.Length -gt 65536) { exit 1 }
$hex = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
[Console]::Write((@('HERDR_STATUS_V1', 'platform 57696e646f7773', ('windows ' + $hex), 'END', '') -join [char]10))
`;

const count = n => Number.isSafeInteger(n) && n >= 0;
const rows = value => Array.isArray(value) ? value : [];

function memory(data) {
  const total = data.totalKiB * 1024;
  if (!count(total) || total === 0) return null;
  const free = data.availableKiB * 1024;
  const available = count(data.availableKiB) && free <= total ? free : null;
  const used = available === null ? null : total - available;
  let swapTotal = null, swapUsed = null;
  if (Array.isArray(data.pages) && data.pages.every(page => count(page?.AllocatedBaseSize)
    && count(page?.CurrentUsage) && page.CurrentUsage <= page.AllocatedBaseSize)) {
    swapTotal = data.pages.reduce((sum, page) => sum + page.AllocatedBaseSize * 1024 ** 2, 0);
    swapUsed = data.pages.reduce((sum, page) => sum + page.CurrentUsage * 1024 ** 2, 0);
  }
  return { total, available, used, percent: used === null ? null : used / total * 100, swapTotal, swapUsed };
}

function disks(data) {
  const disks = [];
  const seen = new Set();
  for (const row of rows(data)) {
    const drive = row?.DeviceID?.toString().toUpperCase();
    const { Size: total, FreeSpace: available, FileSystem: fs } = row ?? {};
    if (!/^[A-Z]:$/.test(drive) || seen.has(drive) || !count(total) || !total || !count(available) || available > total) continue;
    const used = total - available;
    seen.add(drive);
    disks.push({ device: drive, key: drive, mount: drive + "/", fs: typeof fs === "string" ? fs : "", total, available, used, percent: used / total * 100 });
  }
  if (!disks.length) return null;
  const sum = key => disks.reduce((value, disk) => value + disk[key], 0);
  const total = sum("total"), used = sum("used");
  return { total, used, available: sum("available"), percent: used / total * 100, scope: "local", disks };
}

function counters(data) {
  const map = Object.create(null);
  for (const row of rows(data)) {
    if (typeof row?.name === "string" && row.name && count(row.rx) && count(row.tx)) map[row.name] = { rx: row.rx, tx: row.tx };
  }
  return map;
}

export function deriveWindowsSample(json, at, responseMs, first = false) {
  const data = JSON.parse(json);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid Windows status response");
  const cpuRows = rows(data.cpu);
  const usage = row => first || !valid(row?.PercentProcessorTime) ? null : clamp(row.PercentProcessorTime);
  const cores = cpuRows.filter(row => typeof row?.Name === "string" && /^\d+$/.test(row.Name));
  const cpu = { percent: usage(cpuRows.find(row => row?.Name === "_Total")), count: cores.length || null,
    cores: cores.slice(0, 12).map(row => ({ name: "cpu" + row.Name, percent: usage(row) })) };
  const mem = memory(data), disk = disks(data.disk);
  const network = networkRates(first ? null : counters(data.net0), counters(data.net1), data.elapsed);
  if (!cpu.count && cpu.percent == null && !mem && !disk && network?.rx == null) throw new Error("no-data");
  const processes = rows(data.processes).filter(p => typeof p?.ProcessName === "string" && p.Id > 0
    && count(p.Id) && count(p.WorkingSet64)).slice(0, 5).map(p => ({
    pid: p.Id, name: p.ProcessName, rss: p.WorkingSet64,
    percent: mem ? clamp(p.WorkingSet64 / mem.total * 100) : null,
  }));
  return { at, platform: "Windows", cpu, memory: mem, network, disk, load: null,
    uptime: valid(data.uptime) ? data.uptime : null, os: typeof data.os === "string" ? data.os : "Windows",
    kernel: typeof data.version === "string" ? data.version : null, responseMs, processes,
    partial: mem?.percent == null || !disk || (!first && (cpu.percent == null || network?.rx == null)) };
}
