'use client';

import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import * as echarts from 'echarts';
import type { EChartsOption, ECElementEvent } from 'echarts';

export interface EChartBoxHandle {
  exportPngDataUrl: () => string | null;
}

interface EChartBoxProps {
  option: EChartsOption;
  height?: number | string;
  onPointClick?: (params: ECElementEvent) => void;
}

const EChartBox = forwardRef<EChartBoxHandle, EChartBoxProps>(function EChartBox(
  { option, height = 280, onPointClick }: EChartBoxProps,
  ref
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const clickHandlerRef = useRef(onPointClick);

  useImperativeHandle(
    ref,
    () => ({
      exportPngDataUrl: () => {
        if (!chartRef.current) return null;
        const backgroundColor =
          typeof window !== 'undefined'
            ? window.getComputedStyle(document.documentElement).getPropertyValue('--card-bg').trim() || '#ffffff'
            : '#ffffff';
        return chartRef.current.getDataURL({
          type: 'png',
          pixelRatio: 2,
          backgroundColor
        });
      }
    }),
    []
  );

  useEffect(() => {
    clickHandlerRef.current = onPointClick;
  }, [onPointClick]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const instance = echarts.init(el);
    chartRef.current = instance;

    instance.on('click', (params: ECElementEvent) => {
      clickHandlerRef.current?.(params);
    });

    const observer = new ResizeObserver(() => {
      instance.resize();
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      instance.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!chartRef.current) return;
    chartRef.current.setOption(option, { notMerge: true });
  }, [option]);

  return (
    <div
      ref={containerRef}
      style={{ height: typeof height === 'number' ? `${height}px` : height, width: '100%' }}
    />
  );
});

export default EChartBox;
