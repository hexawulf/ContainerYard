import { useMemo } from 'react';
import { Activity, HardDrive, Network, PlayCircle, StopCircle, AlertCircle, CheckCircle } from 'lucide-react';
import type { EventTone } from '@/lib/eventKind';
import type { StatsDataPoint } from '@shared/schema';

interface TimelineStripProps {
  stats: StatsDataPoint[];
  events?: Array<{ ts: string; type: 'start' | 'stop' | 'health' | 'restart'; label: string; tone?: EventTone }>;
  onSpikeClick?: (timestamp: string, metric: 'cpu' | 'mem' | 'net') => void;
  onTimestampClick?: (timestamp: string, metric?: 'cpu' | 'mem' | 'net') => void;
}

type Metric = 'cpu' | 'mem' | 'net';

/**
 * One small line chart as a plain SVG polyline (no chart library): the strip
 * renders when the dashboard opens, so it must not pull in recharts. Each
 * data point gets an invisible hover/click segment with a native <title>
 * tooltip; clicking a segment jumps the logs to that point's time.
 */
function MiniChart({
  chartData,
  pick,
  color,
  domainMax,
  metric,
  onPick,
}: {
  chartData: Array<{ tsISO: string; label: string; value: number }>;
  pick: (d: { tsISO: string; label: string; value: number }) => number;
  color: string;
  domainMax: number;
  metric: Metric;
  onPick: (tsISO: string, metric: Metric) => void;
}) {
  const n = chartData.length;
  const points = chartData
    .map((d, i) => {
      const x = n > 1 ? (i / (n - 1)) * 100 : 0;
      const v = Math.max(0, Math.min(pick(d), domainMax));
      const y = 70 - (v / domainMax) * 70;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(' ');
  const segW = 100 / n;

  return (
    <svg viewBox="0 0 100 70" preserveAspectRatio="none" className="h-[70px] w-full">
      <polyline
        points={points}
        fill="none"
        stroke={color}
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      {chartData.map((d, i) => (
        <rect
          key={i}
          x={i * segW}
          y={0}
          width={segW}
          height={70}
          fill="transparent"
          onClick={() => onPick(d.tsISO, metric)}
        >
          <title>{`${d.label}  ${pick(d).toFixed(1)}${metric === 'net' ? ' KB/s' : '%'}`}</title>
        </rect>
      ))}
    </svg>
  );
}

export function TimelineStrip({ stats, events = [], onSpikeClick, onTimestampClick }: TimelineStripProps) {
  const chartData = useMemo(() => {
    return stats.map((stat, idx) => ({
      ts: new Date(stat.ts).getTime(),
      tsISO: stat.ts,
      cpu: stat.cpuPct,
      mem: stat.memPct,
      net: ((stat.netRx + stat.netTx) / 1024) || 0,
      label: new Date(stat.ts).toLocaleTimeString('en-US', { 
        hour12: false, 
        hour: '2-digit', 
        minute: '2-digit', 
        second: '2-digit' 
      }),
      idx,
    }));
  }, [stats]);

  const handlePointClick = (tsISO: string, metric: Metric) => {
    if (onTimestampClick) {
      onTimestampClick(tsISO, metric);
    } else if (onSpikeClick) {
      onSpikeClick(tsISO, metric);
    }
  };

  const netMax = useMemo(
    () => Math.max(...chartData.map((d) => d.net), 1),
    [chartData],
  );

  // Detect spikes: data points significantly higher than local average
  const spikes = useMemo(() => {
    const detected: Array<{ idx: number; metric: Metric; value: number; ts: string }> = [];
    const window = 5; // Look at 5 neighbors on each side
    const threshold = 1.5; // 50% higher than local average

    chartData.forEach((point, idx) => {
      if (idx < window || idx >= chartData.length - window) return;

      // Check CPU spike
      const cpuLocalAvg = chartData
        .slice(idx - window, idx + window + 1)
        .filter((_, i) => i !== window)
        .reduce((sum, p) => sum + p.cpu, 0) / (window * 2);
      if (point.cpu > cpuLocalAvg * threshold && point.cpu > 30) {
        detected.push({ idx, metric: 'cpu', value: point.cpu, ts: point.tsISO });
      }

      // Check Memory spike
      const memLocalAvg = chartData
        .slice(idx - window, idx + window + 1)
        .filter((_, i) => i !== window)
        .reduce((sum, p) => sum + p.mem, 0) / (window * 2);
      if (point.mem > memLocalAvg * threshold && point.mem > 30) {
        detected.push({ idx, metric: 'mem', value: point.mem, ts: point.tsISO });
      }

      // Check Network spike
      const netLocalAvg = chartData
        .slice(idx - window, idx + window + 1)
        .filter((_, i) => i !== window)
        .reduce((sum, p) => sum + p.net, 0) / (window * 2);
      if (point.net > netLocalAvg * threshold && point.net > 10) {
        detected.push({ idx, metric: 'net', value: point.net, ts: point.tsISO });
      }
    });

    return detected;
  }, [chartData]);

  const eventMarkers = useMemo(() => {
    return events.map(event => ({
      ...event,
      ts: new Date(event.ts).getTime(),
    }));
  }, [events]);

  const getEventIcon = (type: string, tone?: EventTone) => {
    const color =
      tone === 'running'
        ? 'text-status-running'
        : tone === 'danger'
          ? 'text-status-danger'
          : tone === 'warning'
            ? 'text-status-warning'
            : 'text-muted-foreground';
    switch (type) {
      case 'start':
        return <PlayCircle className={`h-3 w-3 ${color}`} />;
      case 'stop':
        return <StopCircle className={`h-3 w-3 ${color}`} />;
      case 'health':
        // A healthy transition is good news: check icon in the running
        // colour; only an unhealthy transition gets the alert icon.
        return tone === 'running' ? (
          <CheckCircle className={`h-3 w-3 ${color}`} />
        ) : (
          <AlertCircle className={`h-3 w-3 ${color}`} />
        );
      case 'restart':
        return <Activity className={`h-3 w-3 ${color}`} />;
      default:
        return null;
    }
  };

  if (chartData.length === 0) {
    return (
      <div className="h-32 border-b bg-card/50 backdrop-blur-sm flex items-center justify-center text-muted-foreground text-sm">
        No metrics data available
      </div>
    );
  }

  const charts: Array<{ metric: Metric; title: string; icon: React.ReactNode; color: string; pick: (d: (typeof chartData)[number]) => number; domainMax: number }> = [
    {
      metric: 'cpu',
      title: 'CPU %',
      icon: <Activity className="h-3 w-3 text-[hsl(var(--chart-1))]" />,
      color: 'hsl(var(--chart-1))',
      pick: (d) => d.cpu,
      domainMax: 100,
    },
    {
      metric: 'mem',
      title: 'Memory %',
      icon: <HardDrive className="h-3 w-3 text-[hsl(var(--chart-2))]" />,
      color: 'hsl(var(--chart-2))',
      pick: (d) => d.mem,
      domainMax: 100,
    },
    {
      metric: 'net',
      title: 'Network KB/s',
      icon: <Network className="h-3 w-3 text-[hsl(var(--chart-5))]" />,
      color: 'hsl(var(--chart-5))',
      pick: (d) => d.net,
      domainMax: netMax,
    },
  ];

  return (
    <div className="h-32 border-b bg-card/50 backdrop-blur-sm sticky top-0 z-10" data-testid="timeline-strip">
      <div className="grid grid-cols-3 h-full">
        {charts.map((chart, i) => (
          <div
            key={chart.metric}
            className={`${i < charts.length - 1 ? 'border-r' : ''} p-2 cursor-crosshair group transition-colors hover:bg-accent/10`}
            title="Click to jump logs to this time"
          >
            <div className="flex items-center gap-2 mb-1">
              {chart.icon}
              <span className="text-xs text-muted-foreground">{chart.title}</span>
            </div>
            <MiniChart
              chartData={chartData.map((d) => ({ tsISO: d.tsISO, label: d.label, value: chart.pick(d) }))}
              pick={(d) => d.value}
              color={chart.color}
              domainMax={chart.domainMax}
              metric={chart.metric}
              onPick={handlePointClick}
            />
          </div>
        ))}
      </div>

      {/* Event Markers */}
       {Array.isArray(eventMarkers) && eventMarkers.length > 0 && (
        <div className="absolute top-0 left-0 right-0 h-full pointer-events-none">
          {eventMarkers.map((event, idx) => {
             const rawPercentage = Array.isArray(chartData) && chartData.length > 0 
               ? ((event.ts - chartData[0].ts) / (chartData[chartData.length - 1].ts - chartData[0].ts)) * 100
               : 0;
            // B4: clamp into the chart range — an event outside the stats
            // window must not stick out and overflow the page horizontally.
            const percentage = Math.max(0, Math.min(100, rawPercentage));
            
            return (
              <div
                key={idx}
                className="absolute top-0 bottom-0 w-0.5 bg-border pointer-events-auto group"
                style={{ left: `${percentage}%` }}
                title={event.label}
              >
                <div className="absolute top-1 left-1/2 -translate-x-1/2">
                  {getEventIcon(event.type, event.tone)}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Spike Indicators */}
       {Array.isArray(spikes) && spikes.length > 0 && onSpikeClick && (
        <div className="absolute top-0 left-0 right-0 h-full pointer-events-none">
          {spikes.map((spike, idx) => {
            const spikeData = chartData[spike.idx];
            if (!spikeData) return null;

             const percentage = Array.isArray(chartData) && chartData.length > 0 
               ? ((spikeData.ts - chartData[0].ts) / (chartData[chartData.length - 1].ts - chartData[0].ts)) * 100
               : 0;
            
            const getColor = (metric: string) => {
              switch (metric) {
                case 'cpu': return 'hsl(var(--chart-1))';
                case 'mem': return 'hsl(var(--chart-2))';
                case 'net': return 'hsl(var(--chart-5))';
                default: return 'hsl(var(--primary))';
              }
            };

            const getYPosition = (metric: string) => {
              switch (metric) {
                case 'cpu': return '15%';
                case 'mem': return '48%';
                case 'net': return '82%';
                default: return '50%';
              }
            };

            return (
              <div
                key={`${spike.metric}-${idx}`}
                className="absolute pointer-events-auto cursor-pointer hover-elevate active-elevate-2 transition-all"
                style={{ 
                  left: `${percentage}%`,
                  top: getYPosition(spike.metric),
                  transform: 'translate(-50%, -50%)',
                }}
                onClick={() => onSpikeClick(spike.ts, spike.metric)}
                title={`${spike.metric?.toUpperCase() || 'METRIC'} spike: ${spike.value.toFixed(1)}${spike.metric === 'net' ? ' KB/s' : '%'}\nClick to view logs`}
                data-testid={`spike-${spike.metric}-${spike.idx}`}
              >
                <div 
                  className="w-3 h-3 rounded-full border-2 bg-background"
                  style={{ borderColor: getColor(spike.metric) }}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
