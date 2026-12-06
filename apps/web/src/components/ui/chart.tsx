'use client';

import * as React from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BarChart3, LineChart as LineChartIcon } from '@/components/icons';
import SegmentedPills from '@/components/ui/segmented-pills';
import { niceScale } from '@/lib/analyticsMath';
import { cn } from '@/lib/utils';

/**
 * shadcn-style chart primitives on brand tokens. Colors resolve through the
 * app's CSS vars so charts flip with the theme automatically:
 *  --color-chart       the series mark (deep gold on light, brand yellow on dark;
 *                      both pass 3:1 against their card)
 *  --color-chart-tick  axis text, readable in both themes (faint was ~3.9:1 on dark)
 * Marks follow the house chart rules: 2px line with a soft area wash and no
 * dot on every point, 4px rounded bar tops anchored square to the baseline,
 * recessive grid, a crosshair + ringed active dot on hover.
 */

const SERIES = 'var(--color-chart)';
const TICK = { fill: 'var(--color-chart-tick)', fontSize: 11 } as const;

/** Recharts measures the DOM, so charts mount client-side only. The wrapper
 *  keeps its explicit height during SSR, so there is no layout shift. */
function useMounted() {
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  return mounted;
}

function ChartContainer({
  className,
  style,
  children,
}: {
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactElement;
}) {
  const mounted = useMounted();
  return (
    <div className={cn('w-full', className)} style={style}>
      {mounted ? (
        <ResponsiveContainer width="100%" height="100%">
          {children}
        </ResponsiveContainer>
      ) : null}
    </div>
  );
}

function ChartTooltip(props: React.ComponentProps<typeof Tooltip>) {
  return <Tooltip cursor={{ fill: 'var(--color-surface)' }} {...props} />;
}

function ChartTooltipContent({
  active,
  payload,
  label,
  formatter,
}: {
  active?: boolean;
  payload?: { value?: number | string; name?: string }[];
  label?: string | number;
  formatter?: (value: number | string) => string;
}) {
  if (!active || !payload?.length) return null;
  const v = payload[0]?.value ?? '';
  return (
    <div className="rounded-xl border border-line bg-card px-3 py-2 shadow-[0_18px_40px_-16px_rgba(25,21,18,0.4)]">
      {label !== undefined ? <p className="text-[11px] font-bold text-muted">{label}</p> : null}
      <p className="font-display text-sm font-extrabold tabular-nums text-ink">
        {formatter ? formatter(v) : v}
      </p>
    </div>
  );
}

type Datum = Record<string, string | number | null>;

/** Compact tick text: 1200 → 1.2k, 2500000 → 2.5M. */
const tick = (v: number): string => {
  const a = Math.abs(v);
  if (a >= 1_000_000) return `${Number((v / 1_000_000).toFixed(1))}M`;
  if (a >= 1000) return `${Number((v / 1000).toFixed(1))}k`;
  return String(Number(v.toFixed(2)));
};

/**
 * Value axis shared by the bar and line charts: starts at zero, tops out on a
 * round number (lib/analyticsMath niceScale, the same scale mobile draws) and
 * is labelled, so a bar's height reads as a real value. Whole-number series
 * never get fractional ticks.
 */
function useValueAxis(data: Datum[], dataKey: string, domainMax?: number) {
  return React.useMemo(() => {
    const values = data.map((d) => Number(d[dataKey])).filter((v) => Number.isFinite(v));
    const integer = values.every((v) => Number.isInteger(v));
    return niceScale(Math.max(domainMax ?? 0, ...values, 0), 4, integer);
  }, [data, dataKey, domainMax]);
}

function ValueAxis({ scale }: { scale: { max: number; ticks: number[] } }) {
  return (
    <YAxis
      width={36}
      domain={[0, scale.max]}
      ticks={scale.ticks}
      allowDecimals={false}
      tickLine={false}
      axisLine={false}
      tickFormatter={tick}
      tick={TICK}
    />
  );
}

/** Vertical bars on a shared axis, the workhorse for per-day / per-week counts. */
function ChartBar({
  data,
  dataKey,
  labelKey,
  color = SERIES,
  height = 176,
  domainMax,
  formatter,
  xInterval = 0,
  className,
}: {
  data: Datum[];
  dataKey: string;
  labelKey: string;
  color?: string;
  height?: number;
  domainMax?: number;
  formatter?: (value: number | string) => string;
  xInterval?: number;
  className?: string;
}) {
  const scale = useValueAxis(data, dataKey, domainMax);
  return (
    <ChartContainer className={className} style={{ height }}>
      <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barCategoryGap="30%">
        <CartesianGrid vertical={false} stroke="var(--color-line)" strokeDasharray="3 4" />
        <XAxis
          dataKey={labelKey}
          tickLine={false}
          axisLine={false}
          interval={xInterval}
          tick={TICK}
          minTickGap={10}
        />
        <ValueAxis scale={scale} />
        <ChartTooltip content={<ChartTooltipContent formatter={formatter} />} />
        {/* A tiny non-zero value stays visible; a zero day draws no bar. */}
        <Bar
          dataKey={dataKey}
          fill={color}
          radius={[4, 4, 0, 0]}
          maxBarSize={32}
          activeBar={{ fillOpacity: 0.8 }}
          minPointSize={(v: number | null | undefined) => (Number(v) > 0 ? 3 : 0)}
        />
      </BarChart>
    </ChartContainer>
  );
}

/** Filled area for a running total (follower growth, cumulative sends). */
function ChartArea({
  data,
  dataKey,
  labelKey,
  color = SERIES,
  height = 176,
  formatter,
  className,
}: {
  data: Datum[];
  dataKey: string;
  labelKey: string;
  color?: string;
  height?: number;
  formatter?: (value: number | string) => string;
  className?: string;
}) {
  const id = React.useId();
  return (
    <ChartContainer className={className} style={{ height }}>
      <AreaChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: 4 }}>
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.22} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="var(--color-line)" strokeDasharray="3 4" />
        <XAxis
          dataKey={labelKey}
          tickLine={false}
          axisLine={false}
          interval={0}
          tick={TICK}
          minTickGap={10}
        />
        <YAxis hide domain={[0, 'auto']} />
        <ChartTooltip content={<ChartTooltipContent formatter={formatter} />} />
        <Area
          type="linear"
          dataKey={dataKey}
          stroke={color}
          strokeWidth={2}
          fill={`url(#${id})`}
          dot={false}
          activeDot={{ r: 5, fill: color, stroke: 'var(--color-card)', strokeWidth: 2 }}
        />
      </AreaChart>
    </ChartContainer>
  );
}

/** Trend line (interactions per day, follower growth): straight segments
 *  between real data points (no smoothing between days), a null value is a
 *  gap, never bridged. A soft wash under the line gives it weight without a
 *  dot on every day; points only show when there are few of them. */
function ChartLine({
  data,
  dataKey,
  labelKey,
  color = SERIES,
  height = 176,
  domainMax,
  formatter,
  xInterval = 0,
  className,
}: {
  data: Datum[];
  dataKey: string;
  labelKey: string;
  color?: string;
  height?: number;
  domainMax?: number;
  formatter?: (value: number | string) => string;
  xInterval?: number;
  className?: string;
}) {
  const scale = useValueAxis(data, dataKey, domainMax);
  const id = React.useId();
  const dots = data.length <= 12;
  return (
    <ChartContainer className={className} style={{ height }}>
      <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.22} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="var(--color-line)" strokeDasharray="3 4" />
        <XAxis
          dataKey={labelKey}
          tickLine={false}
          axisLine={false}
          interval={xInterval}
          tick={TICK}
          minTickGap={10}
        />
        <ValueAxis scale={scale} />
        <ChartTooltip
          cursor={{ stroke: 'var(--color-chart-tick)', strokeWidth: 1, strokeDasharray: '3 3' }}
          content={<ChartTooltipContent formatter={formatter} />}
        />
        <Area
          type="linear"
          dataKey={dataKey}
          stroke={color}
          strokeWidth={2}
          fill={`url(#${id})`}
          connectNulls={false}
          dot={dots ? { r: 4, fill: color, stroke: 'var(--color-card)', strokeWidth: 2 } : false}
          activeDot={{ r: 5, fill: color, stroke: 'var(--color-card)', strokeWidth: 2 }}
        />
      </AreaChart>
    </ChartContainer>
  );
}

export type ChartMode = 'bar' | 'line';

export interface ChartSeries {
  key: string;
  label: string;
  color: string;
  format?: (value: number) => string;
}

/** Tooltip for several series: one row per series, its colour, its value. */
function MultiTooltipContent({
  active,
  payload,
  label,
  series,
}: {
  active?: boolean;
  payload?: { value?: number | string; dataKey?: string | number }[];
  label?: string | number;
  series: ChartSeries[];
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="min-w-[150px] rounded-xl border border-line bg-card px-3 py-2 shadow-[0_18px_40px_-16px_rgba(25,21,18,0.4)]">
      {label !== undefined ? <p className="mb-1 text-[11px] font-bold text-muted">{label}</p> : null}
      {series.map((s) => {
        const row = payload.find((p) => p.dataKey === s.key);
        const v = Number(row?.value ?? 0);
        return (
          <p key={s.key} className="flex items-center gap-2 text-xs">
            <span className="h-2 w-3 rounded-sm" style={{ background: s.color }} aria-hidden="true" />
            <span className="flex-1 text-soft">{s.label}</span>
            <span className="font-display font-extrabold tabular-nums text-ink">{s.format ? s.format(v) : v}</span>
          </p>
        );
      })}
    </div>
  );
}

/**
 * Several metrics over the same days, each in its own colour and on its own
 * scale (followers in thousands and an engagement rate in % can share the
 * chart without one flattening the other). The first series owns the
 * labelled axis; the tooltip gives every series its real value.
 */
function ChartMulti({
  mode,
  data,
  series,
  labelKey,
  height = 176,
  xInterval = 0,
  className,
}: {
  mode: ChartMode;
  data: Datum[];
  series: ChartSeries[];
  labelKey: string;
  height?: number;
  xInterval?: number;
  className?: string;
}) {
  const first = useValueAxis(data, series[0]?.key ?? '');
  const axes = series.map((s, i) =>
    i === 0 ? (
      <YAxis
        key={s.key}
        yAxisId={s.key}
        width={36}
        domain={[0, first.max]}
        ticks={first.ticks}
        allowDecimals={false}
        tickLine={false}
        axisLine={false}
        tickFormatter={tick}
        tick={TICK}
      />
    ) : (
      <YAxis key={s.key} yAxisId={s.key} hide orientation="right" width={0} domain={[0, 'auto']} />
    ),
  );
  const common = { data, margin: { top: 8, right: 8, bottom: 0, left: 0 } };
  const x = <XAxis dataKey={labelKey} tickLine={false} axisLine={false} interval={xInterval} tick={TICK} minTickGap={10} />;
  const grid = <CartesianGrid vertical={false} yAxisId={series[0]?.key} stroke="var(--color-line)" strokeDasharray="3 4" />;
  return (
    <ChartContainer className={className} style={{ height }}>
      {mode === 'bar' ? (
        <BarChart {...common} barCategoryGap="24%">
          {grid}
          {x}
          {axes}
          <ChartTooltip content={<MultiTooltipContent series={series} />} />
          {series.map((s) => (
            <Bar key={s.key} yAxisId={s.key} dataKey={s.key} fill={s.color} radius={[3, 3, 0, 0]} maxBarSize={18} />
          ))}
        </BarChart>
      ) : (
        <LineChart {...common}>
          {grid}
          {x}
          {axes}
          <ChartTooltip
            cursor={{ stroke: 'var(--color-chart-tick)', strokeWidth: 1, strokeDasharray: '3 3' }}
            content={<MultiTooltipContent series={series} />}
          />
          {series.map((s) => (
            <Line
              key={s.key}
              yAxisId={s.key}
              type="linear"
              dataKey={s.key}
              stroke={s.color}
              strokeWidth={2}
              dot={data.length <= 12 ? { r: 3, fill: s.color, stroke: 'var(--color-card)', strokeWidth: 2 } : false}
              activeDot={{ r: 5, fill: s.color, stroke: 'var(--color-card)', strokeWidth: 2 }}
              connectNulls={false}
            />
          ))}
        </LineChart>
      )}
    </ChartContainer>
  );
}

/** One series drawn as bars or a line on the same axis; the analytics
 *  cards switch between the two with ChartModeToggle. */
function ChartTrend({ mode, ...props }: React.ComponentProps<typeof ChartBar> & { mode: ChartMode }) {
  return mode === 'line' ? <ChartLine {...props} /> : <ChartBar {...props} />;
}

/** Line ↔ bar switch, the same control and order as the mobile app. */
function ChartModeToggle({
  value,
  onChange,
  labels,
}: {
  value: ChartMode;
  onChange: (mode: ChartMode) => void;
  labels: { type: string; bar: string; line: string };
}) {
  return (
    <SegmentedPills
      ariaLabel={labels.type}
      size="sm"
      value={value}
      onChange={onChange}
      options={[
        {
          value: 'line' as const,
          title: labels.line,
          label: (
            <>
              <LineChartIcon className="h-3.5 w-3.5" aria-hidden="true" />
              {labels.line}
            </>
          ),
        },
        {
          value: 'bar' as const,
          title: labels.bar,
          label: (
            <>
              <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
              {labels.bar}
            </>
          ),
        },
      ]}
    />
  );
}

export interface HBarRow {
  key: string;
  label: React.ReactNode;
  value: number;
  max: number;
  color?: string;
  hint?: React.ReactNode;
  trailing?: React.ReactNode;
}

/** Horizontal bar list for funnels and leaderboards, server-safe (no SVG). */
function HBarList({ rows, className }: { rows: HBarRow[]; className?: string }) {
  return (
    <ul className={cn('space-y-3', className)}>
      {rows.map((r) => (
        <li key={r.key}>
          <div className="flex items-baseline justify-between gap-2 text-sm">
            <span className="min-w-0 truncate font-bold">{r.label}</span>
            <span className="shrink-0 font-display font-extrabold">{r.trailing ?? r.value}</span>
          </div>
          <div className="mt-1 h-2 overflow-hidden rounded-full bg-surface">
            <div
              className="h-full rounded-full"
              style={{
                width: `${Math.round((r.value / Math.max(1, r.max)) * 100)}%`,
                background: r.color ?? 'var(--color-ink)',
              }}
            />
          </div>
          {r.hint ? <p className="mt-1 text-[11px] text-muted">{r.hint}</p> : null}
        </li>
      ))}
    </ul>
  );
}

export {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  ChartBar,
  ChartArea,
  ChartLine,
  ChartTrend,
  ChartMulti,
  ChartModeToggle,
  HBarList,
};
