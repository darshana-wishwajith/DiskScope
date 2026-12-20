import { useMemo, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Gauge,
  HardDrive,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Thermometer,
  Usb,
  AlertTriangle,
} from 'lucide-react';
import type {
  BenchmarkResult,
  DevicesResponse,
  StorageDeviceInfo,
  TelemetryPacket,
} from '../engine/types';
import { formatBytes, formatCount, formatPercent } from '../engine/format';
import { runDeviceBenchmark } from '../engine/liveScanner';
import { TemperatureChart, ThroughputChart, type ThroughputPoint } from './TelemetryCharts';

interface DevicesViewProps {
  devicesData: DevicesResponse | null;
  devicesLoading: boolean;
  devicesError?: string | null;
  telemetryHistory: ThroughputPoint[];
  deviceTelemetryHistory?: Record<string, ThroughputPoint[]>;
  latestTelemetry: TelemetryPacket | null;
  activeScanPath: string | null;
  scanning: boolean;
  isDark: boolean;
  onRefreshDevices: () => void;
  onScanPath: (mountPath: string) => void;
}

function deviceKindLabel(dev: StorageDeviceInfo): string {
  switch (dev.kind) {
    case 'nvme':
      return 'NVMe SSD';
    case 'ssd':
      return 'SATA SSD';
    case 'hdd':
      return 'HDD';
    case 'external':
      return 'External';
    case 'virtual':
      return 'Virtual Host';
    default:
      return 'Storage';
  }
}

export function DevicesView({
  devicesData,
  devicesLoading,
  devicesError,
  telemetryHistory,
  deviceTelemetryHistory = {},
  latestTelemetry,
  activeScanPath,
  scanning,
  isDark,
  onRefreshDevices,
  onScanPath,
}: DevicesViewProps) {
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [chartScope, setChartScope] = useState<'all' | string>('all');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [benchmarkingId, setBenchmarkingId] = useState<string | null>(null);
  const [benchmarks, setBenchmarks] = useState<Record<string, BenchmarkResult>>({});
  const [benchError, setBenchError] = useState<string | null>(null);

  const devices = devicesData?.devices ?? [];
  const activeDevice = useMemo(() => {
    if (selectedDeviceId) {
      const found = devices.find((d) => d.id === selectedDeviceId);
      if (found) return found;
    }
    return devices[0] ?? null;
  }, [devices, selectedDeviceId]);

  const scopedDevice = useMemo(() => {
    if (chartScope === 'all') return null;
    return devices.find((d) => d.id === chartScope) ?? null;
  }, [chartScope, devices]);

  const scopedHistory = useMemo(() => {
    if (scopedDevice && deviceTelemetryHistory[scopedDevice.id]?.length) {
      return deviceTelemetryHistory[scopedDevice.id];
    }
    return telemetryHistory;
  }, [scopedDevice, deviceTelemetryHistory, telemetryHistory]);

  const scopedTelemetrySample = useMemo(() => {
    if (!scopedDevice || !latestTelemetry) return null;
    return latestTelemetry.devices.find((d) => d.deviceId === scopedDevice.id) ?? null;
  }, [scopedDevice, latestTelemetry]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const isExpanded = (id: string) => expandedIds.has(id) || devices.length === 1;

  const handleBenchmark = async (dev: StorageDeviceInfo) => {
    setBenchmarkingId(dev.id);
    setBenchError(null);
    const targetMount =
      dev.logicalDrives.find((l) => !l.isReadOnly)?.mountPath ??
      dev.logicalDrives[0]?.mountPath ??
      devicesData?.defaultPath ??
      '/tmp';
    try {
      const res = await runDeviceBenchmark(dev.id, targetMount, 16);
      setBenchmarks((prev) => ({ ...prev, [dev.id]: res }));
    } catch (err) {
      setBenchError((err as Error).message || 'Speed test failed');
    } finally {
      setBenchmarkingId(null);
    }
  };

  const sourceLabel =
    latestTelemetry?.source === 'diskstats'
      ? scopedDevice
        ? `${scopedDevice.name}`
        : 'All disks (live)'
      : latestTelemetry?.source === 'process-io'
        ? 'Live I/O stream'
        : undefined;

  const displayReadIops = scopedTelemetrySample
    ? scopedTelemetrySample.readIops
    : (latestTelemetry?.totalReadIops ?? 0);
  const displayWriteIops = scopedTelemetrySample
    ? scopedTelemetrySample.writeIops
    : (latestTelemetry?.totalWriteIops ?? 0);
  const tempTargetDevice = scopedDevice ?? activeDevice;

  return (
    <div className="space-y-6">
      {/* Header row (flat hairline, no generic card wrapper) */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200 pb-4 dark:border-zinc-800">
        <div>
          <h1 className="font-display text-lg font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Storage Devices &amp; Telemetry
          </h1>
          <p className="mt-0.5 text-[13px] text-zinc-500 dark:text-zinc-400">
            {devicesData
              ? `${devicesData.hostname} · ${devicesData.os} · ${devicesData.kernel}`
              : 'Probing physical storage controllers and logical volumes...'}
          </p>
        </div>

        <button
          type="button"
          onClick={onRefreshDevices}
          disabled={devicesLoading}
          className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-800 transition-colors hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${devicesLoading ? 'animate-spin' : ''}`} />
          <span>Rescan Hardware</span>
        </button>
      </div>

      {/* Honest sensor notice when running inside virtualized container */}
      {devicesData?.sensorNote && (
        <div className="flex items-start gap-2.5 rounded-md border border-amber-200/80 bg-amber-50/70 px-3.5 py-2.5 text-[12px] text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/25 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>{devicesData.sensorNote}</span>
        </div>
      )}

      {/* Device telemetry scope selector when multiple drives are detected */}
      {devices.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setChartScope('all')}
            className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
              chartScope === 'all'
                ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-[#13161B] dark:text-zinc-400 dark:hover:bg-zinc-800'
            }`}
          >
            All Drives ({devices.length})
          </button>
          {devices.map((d) => (
            <button
              key={d.id}
              type="button"
              onClick={() => {
                setChartScope(d.id);
                setSelectedDeviceId(d.id);
              }}
              className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors max-w-[220px] truncate ${
                chartScope === d.id
                  ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                  : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-[#13161B] dark:text-zinc-400 dark:hover:bg-zinc-800'
              }`}
            >
              {d.name}
            </button>
          ))}
        </div>
      )}

      {/* Real-time Telemetry Charts */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-lg border border-zinc-200 bg-white p-4 lg:col-span-8 dark:border-zinc-800 dark:bg-[#13161B]">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-900 dark:text-zinc-100">
              <Activity className="h-4 w-4 text-zinc-500 dark:text-zinc-400" />
              <span>Real-Time Read / Write Throughput</span>
            </div>
            <div className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
              {formatCount(displayReadIops)} r/s · {formatCount(displayWriteIops)} w/s
            </div>
          </div>
          <ThroughputChart
            history={scopedHistory}
            isDark={isDark}
            height={176}
            sourceLabel={sourceLabel}
          />
        </div>

        <div className="rounded-lg border border-zinc-200 bg-white p-4 lg:col-span-4 dark:border-zinc-800 dark:bg-[#13161B]">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-900 dark:text-zinc-100">
              <Thermometer className="h-4 w-4 text-zinc-500 dark:text-zinc-400" />
              <span>Drive Temperature</span>
            </div>
            {tempTargetDevice && (
              <span className="max-w-[140px] truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                {tempTargetDevice.name}
              </span>
            )}
          </div>
          <TemperatureChart
            history={scopedHistory}
            isDark={isDark}
            height={176}
            unavailableReason={
              tempTargetDevice?.health.temperatureC === null
                ? tempTargetDevice.health.summary ||
                  devicesData?.sensorNote ||
                  'Temperature sensor is not exposed by this OS/device.'
                : null
            }
          />
        </div>
      </section>

      {benchError && (
        <div className="rounded-md border border-red-200 bg-red-50/70 px-3.5 py-2 text-[12px] text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
          {benchError}
        </div>
      )}

      {/* Physical Storage Devices Accordion + Logical Drives */}
      <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
        <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <span className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-100">
            Detected Storage Devices ({devices.length})
          </span>
          <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
            Expand a device to inspect and scan logical drives
          </span>
        </div>

        {devicesLoading && devices.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-12 text-[13px] text-zinc-500 dark:text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Detecting SSDs, HDDs, and external storage devices...</span>
          </div>
        ) : devices.length === 0 ? (
          <div className="space-y-3 py-12 px-4 text-center text-[13px] text-zinc-500 dark:text-zinc-400">
            <p className={devicesError ? 'text-red-600 dark:text-red-400' : ''}>
              {devicesError || 'No storage devices detected on this host.'}
            </p>
            <button
              type="button"
              onClick={onRefreshDevices}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Retry Detection</span>
            </button>
          </div>
        ) : (
          <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {devices.map((dev) => {
              const expanded = isExpanded(dev.id);
              const bench = benchmarks[dev.id];
              const isBenching = benchmarkingId === dev.id;
              const isSelected = activeDevice?.id === dev.id;
              const healthStatus = dev.health.status;

              return (
                <div
                  key={dev.id}
                  className={isSelected ? 'bg-zinc-50/50 dark:bg-zinc-900/30' : ''}
                >
                  {/* Physical Device Header Row */}
                  <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <button
                        type="button"
                        onClick={() => toggleExpand(dev.id)}
                        aria-expanded={expanded}
                        aria-label={`${expanded ? 'Collapse' : 'Expand'} logical drives for ${dev.name}`}
                        className="mt-0.5 rounded p-1 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                      >
                        {expanded ? (
                          <ChevronDown className="h-4 w-4" />
                        ) : (
                          <ChevronRight className="h-4 w-4" />
                        )}
                      </button>

                      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-200">
                        {dev.isExternal ? (
                          <Usb className="h-4 w-4" />
                        ) : (
                          <HardDrive className="h-4 w-4" />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedDeviceId(dev.id);
                            setChartScope(dev.id);
                            toggleExpand(dev.id);
                          }}
                          className="text-left"
                        >
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span className="font-display text-[14px] font-semibold text-zinc-900 dark:text-zinc-100">
                              {dev.name}
                            </span>
                            <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                              {deviceKindLabel(dev)} · {dev.busType}
                            </span>
                          </div>
                          <div className="mt-0.5 font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                            {dev.devicePath}
                            {dev.serial ? ` · S/N ${dev.serial}` : ''}
                            {` · ${dev.logicalDrives.length} logical drive${dev.logicalDrives.length === 1 ? '' : 's'}`}
                          </div>
                        </button>

                        {/* Storage Capacity Bar */}
                        <div className="mt-2.5 max-w-md">
                          <div className="flex items-center justify-between font-mono text-[11px] text-zinc-600 dark:text-zinc-300 tabular-nums">
                            <span>{formatBytes(dev.usedBytes)} allocated</span>
                            <span>
                              {formatBytes(dev.freeBytes)} free of {formatBytes(dev.totalCapacityBytes)}
                            </span>
                          </div>
                          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                            <div
                              className={`h-full rounded-full ${
                                dev.allocatedPercent >= 90
                                  ? 'bg-red-600 dark:bg-red-500'
                                  : dev.allocatedPercent >= 75
                                    ? 'bg-amber-500'
                                    : 'bg-blue-600 dark:bg-blue-500'
                              }`}
                              style={{ width: `${Math.max(1, dev.allocatedPercent)}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Health, Temp & Benchmark Action */}
                    <div className="flex flex-wrap items-center gap-4 shrink-0">
                      <div className="text-right font-mono tabular-nums">
                        <div className="flex items-center justify-end gap-1.5 text-[12px] font-semibold">
                          {healthStatus === 'healthy' ? (
                            <>
                              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                              <span className="text-emerald-700 dark:text-emerald-400">Healthy</span>
                            </>
                          ) : healthStatus === 'warning' ? (
                            <>
                              <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                              <span className="text-amber-700 dark:text-amber-400">Warning</span>
                            </>
                          ) : healthStatus === 'critical' ? (
                            <>
                              <ShieldAlert className="h-3.5 w-3.5 text-red-600 dark:text-red-400" />
                              <span className="text-red-700 dark:text-red-400">Critical</span>
                            </>
                          ) : (
                            <span className="text-zinc-500 dark:text-zinc-400 font-medium">
                              No SMART
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                          {dev.health.temperatureC !== null
                            ? `${dev.health.temperatureC}°C`
                            : 'Temp N/A'}
                          {dev.health.wearPercent !== null
                            ? ` · ${100 - dev.health.wearPercent}% life`
                            : ''}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={isBenching}
                        onClick={() => void handleBenchmark(dev)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
                      >
                        {isBenching ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Gauge className="h-3.5 w-3.5" />
                        )}
                        <span>{isBenching ? 'Testing...' : 'Speed Test'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Measured Benchmark Result Strip */}
                  {bench && (
                    <div className="border-t border-zinc-100 bg-zinc-50/70 px-14 py-2 font-mono text-[11px] text-zinc-700 dark:border-zinc-800/70 dark:bg-zinc-900/50 dark:text-zinc-300 tabular-nums">
                      Measured 16 MiB sequential on {bench.targetPath}:{' '}
                      <strong className="text-blue-700 dark:text-blue-400">
                        Read {formatBytes(bench.readBytesPerSec)}/s
                      </strong>
                      {' · '}
                      <strong className="text-amber-700 dark:text-amber-400">
                        Write {formatBytes(bench.writeBytesPerSec)}/s
                      </strong>
                      {' · '}
                      {bench.elapsedMs} ms
                    </div>
                  )}

                  {/* Nested Logical Drives Dropdown */}
                  {expanded && (
                    <div className="border-t border-zinc-200 bg-zinc-50/40 px-4 py-3 sm:pl-14 dark:border-zinc-800 dark:bg-[#0F1216]">
                      <div className="overflow-x-auto">
                        <table className="w-full border-collapse text-left text-[12px]">
                          <thead>
                            <tr className="border-b border-zinc-200 text-[11px] font-medium text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                              <th className="pb-2 pr-3">Logical Drive</th>
                              <th className="px-3 pb-2">Filesystem</th>
                              <th className="px-3 pb-2 text-right">Allocated</th>
                              <th className="px-3 pb-2 text-right">Free</th>
                              <th className="px-3 pb-2 text-right">Total</th>
                              <th className="pb-2 pl-3 text-right">Action</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-200/70 dark:divide-zinc-800/70">
                            {dev.logicalDrives.map((logical) => {
                              const isCurrent = activeScanPath === logical.mountPath;
                              return (
                                <tr key={logical.id} className="h-10">
                                  <td className="py-2 pr-3">
                                    <div className="font-medium text-zinc-900 dark:text-zinc-100">
                                      {logical.label}
                                      {logical.isSystem && (
                                        <span className="ml-2 text-[10px] font-normal text-zinc-500 dark:text-zinc-400">
                                          System
                                        </span>
                                      )}
                                      {logical.isReadOnly && (
                                        <span className="ml-2 text-[10px] font-normal text-zinc-500 dark:text-zinc-400">
                                          Read-only
                                        </span>
                                      )}
                                    </div>
                                    <div className="font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                                      {logical.mountPath}
                                    </div>
                                  </td>
                                  <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] uppercase text-zinc-600 dark:text-zinc-300">
                                    {logical.fileSystem}
                                  </td>
                                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                                    {formatBytes(logical.usedBytes)}{' '}
                                    <span className="text-zinc-500 dark:text-zinc-400">
                                      ({formatPercent(logical.allocatedPercent / 100)})
                                    </span>
                                  </td>
                                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-zinc-600 dark:text-zinc-300">
                                    {formatBytes(logical.freeBytes)}
                                  </td>
                                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                                    {formatBytes(logical.totalCapacityBytes)}
                                  </td>
                                  <td className="whitespace-nowrap py-2 pl-3 text-right">
                                    <button
                                      type="button"
                                      disabled={scanning}
                                      onClick={() => onScanPath(logical.mountPath)}
                                      className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                                        isCurrent
                                          ? 'bg-blue-600 text-white dark:bg-blue-500'
                                          : 'border border-zinc-200 bg-white text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800'
                                      }`}
                                    >
                                      {isCurrent ? 'Active' : 'Scan Drive'}
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      {/* Real SMART attribute breakdown for the device */}
                      <div className="mt-3 space-y-2 border-t border-zinc-200 pt-3 text-[11px] dark:border-zinc-800">
                        <div className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-3 lg:grid-cols-6">
                          <div>
                            <div className="text-zinc-500 dark:text-zinc-400">Health Source</div>
                            <div className="font-mono text-zinc-900 dark:text-zinc-100">
                              {dev.health.source === 'none' ? 'Unavailable' : dev.health.source}
                            </div>
                          </div>
                          <div>
                            <div className="text-zinc-500 dark:text-zinc-400">Wear / Life</div>
                            <div className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                              {dev.health.wearPercent !== null
                                ? `${100 - dev.health.wearPercent}% (${dev.health.wearPercent}% used)`
                                : 'N/A'}
                            </div>
                          </div>
                          <div>
                            <div className="text-zinc-500 dark:text-zinc-400">Power-On Hours</div>
                            <div className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                              {dev.health.powerOnHours !== null
                                ? `${formatCount(dev.health.powerOnHours)} hrs`
                                : 'N/A'}
                            </div>
                          </div>
                          <div>
                            <div className="text-zinc-500 dark:text-zinc-400">Power Cycles</div>
                            <div className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                              {dev.health.powerCycles !== null
                                ? formatCount(dev.health.powerCycles)
                                : 'N/A'}
                            </div>
                          </div>
                          <div>
                            <div className="text-zinc-500 dark:text-zinc-400">Errors / Reallocated</div>
                            <div className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                              {dev.health.reallocatedSectors !== null ||
                              dev.health.mediaErrors !== null ||
                              dev.health.uncorrectableErrors !== null
                                ? `${dev.health.reallocatedSectors ?? 0} / ${dev.health.mediaErrors ?? dev.health.uncorrectableErrors ?? 0}`
                                : 'N/A'}
                            </div>
                          </div>
                          <div>
                            <div className="text-zinc-500 dark:text-zinc-400">Firmware</div>
                            <div className="font-mono text-zinc-900 dark:text-zinc-100">
                              {dev.health.firmware ?? 'N/A'}
                            </div>
                          </div>
                        </div>
                        {(dev.health.hostReadsBytes !== null || dev.health.hostWritesBytes !== null) && (
                          <div className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                            Lifetime Reads: {dev.health.hostReadsBytes !== null ? formatBytes(dev.health.hostReadsBytes) : 'N/A'}
                            {' · '}
                            Lifetime Writes: {dev.health.hostWritesBytes !== null ? formatBytes(dev.health.hostWritesBytes) : 'N/A'}
                          </div>
                        )}
                        {dev.health.summary && (
                          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                            {dev.health.summary}
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
