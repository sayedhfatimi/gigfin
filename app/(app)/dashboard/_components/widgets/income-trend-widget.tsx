"use client";

import { CartesianGrid, Line, LineChart, XAxis } from "recharts";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import { dailyIncomeSeries } from "@/lib/daily";
import { timeframeLabel } from "@/lib/dates";
import { formatDate } from "@/lib/format";
import { WidgetCard } from "../widget-card";
import type { WidgetProps } from "../widget-types";

const config = {
  income: { label: "Income", color: "var(--chart-1)" },
} satisfies ChartConfig;

// Daily income over the active timeframe, days without income at zero. All
// time starts at the first income rather than the timeframe's open start.
// Global.
export function IncomeTrendWidget({ data }: WidgetProps) {
  const first = data.scoped.income.reduce<string | null>(
    (min, r) => (min === null || r.date < min ? r.date : min),
    null,
  );
  const start =
    data.timeframe === "all" && first !== null ? first : data.range.start;
  const chartData = dailyIncomeSeries(data.scoped.income, {
    start,
    end: data.range.end,
  }).map((d) => ({ label: formatDate(d.date), income: d.incomeMinor / 100 }));

  return (
    <WidgetCard title="Income trend" caption={timeframeLabel(data.timeframe)}>
      {chartData.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No income in this period.
        </p>
      ) : (
        <ChartContainer config={config} className="aspect-auto h-48 w-full">
          <LineChart accessibilityLayer data={chartData}>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="label"
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              minTickGap={24}
            />
            <ChartTooltip content={<ChartTooltipContent />} />
            <Line
              dataKey="income"
              stroke="var(--color-income)"
              dot={false}
              strokeWidth={2}
            />
          </LineChart>
        </ChartContainer>
      )}
    </WidgetCard>
  );
}
