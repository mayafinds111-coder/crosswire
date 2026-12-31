import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3 } from 'lucide-react';
import { etClock, etDate, etDayKey, etShort, etTimeNoZone, money } from '../lib/format.js';

const HEIGHT = 320;

function useElementWidth(ref) {
  const [width, setWidth] = useState(720);

  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const update = () => setWidth(Math.max(280, Math.round(element.getBoundingClientRect().width)));
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);

  return width;
}

function niceStep(range, targetTicks = 4) {
  if (!Number.isFinite(range) || range <= 0) return 1;
  const rough = range / targetTicks;
  const power = 10 ** Math.floor(Math.log10(rough));
  const normalized = rough / power;
  const nice = normalized < 1.5 ? 1 : normalized < 3 ? 2 : normalized < 7 ? 5 : 10;
  return nice * power;
}

function priceAxisLabel(value, step) {
  if (step >= 1) {
    return `$${value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
  }
  return money(value);
}

function CandleChart({ stock }) {
  const wrapRef = useRef(null);
  const width = useElementWidth(wrapRef);
  const [hover, setHover] = useState(null);

  const bars = stock?.bars || [];
  const emaLine = stock?.emaLine || [];
  const vwapLine = stock?.vwapLine || [];
  const markers = stock?.markers || [];

  const geometry = useMemo(() => {
    const n = bars.length;
    if (!n) return null;

    const W = width;
    const top = 18;
    const bottom = 27;
    const left = 8;
    const right = 66;
    const innerW = Math.max(20, W - left - right);
    const innerH = HEIGHT - top - bottom;

    const values = [];
    for (const bar of bars) values.push(bar.h, bar.l);
    for (const value of emaLine) if (Number.isFinite(value)) values.push(value);
    for (const value of vwapLine) if (Number.isFinite(value)) values.push(value);

    let min = Math.min(...values);
    let max = Math.max(...values);
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      min = 0;
      max = 1;
    }
    const rawSpan = Math.max(max - min, Math.abs(max) * 0.002, 0.02);
    const pad = rawSpan * 0.09;
    const yMin = min - pad;
    const yMax = max + pad;

    const step = innerW / n;
    const x = (index) => left + step * (index + 0.5);
    const y = (price) => top + innerH - ((price - yMin) / (yMax - yMin)) * innerH;
    const candleW = Math.max(2.6, Math.min(9, step * 0.56));

    const axisStep = niceStep(yMax - yMin, 4);
    const gridTicks = [];
    for (let value = Math.ceil(yMin / axisStep) * axisStep; value <= yMax; value += axisStep) {
      gridTicks.push({ value, y: y(value) });
    }

    const maxLabels = W < 480 ? 3 : W < 700 ? 5 : 6;
    const labelStride = Math.max(1, Math.ceil(n / maxLabels));
    const labelIndices = [];
    for (let i = 0; i < n; i += labelStride) labelIndices.push(i);
    if (labelIndices[labelIndices.length - 1] !== n - 1) {
      if (labelIndices.length > 1 && n - 1 - labelIndices[labelIndices.length - 1] < labelStride * 0.55) {
        labelIndices[labelIndices.length - 1] = n - 1;
      } else {
        labelIndices.push(n - 1);
      }
    }
    const labelSet = new Set(labelIndices);

    const sessions = [];
    for (let i = 0; i < n; i += 1) {
      const day = etDayKey(bars[i].t);
      if (!sessions.length || sessions[sessions.length - 1].day !== day) {
        sessions.push({ day, start: i, end: i });
      } else {
        sessions[sessions.length - 1].end = i;
      }
    }
    const sessionStarts = new Set(sessions.map((session) => session.start));

    const buildPath = (values) => {
      let d = '';
      for (let i = 0; i < values.length; i += 1) {
        const value = values[i];
        if (!Number.isFinite(value)) continue;
        d += `${d ? 'L' : 'M'}${x(i).toFixed(2)} ${y(value).toFixed(2)} `;
      }
      return d.trim();
    };

    return {
      W,
      top,
      bottom,
      left,
      right,
      innerW,
      innerH,
      step,
      x,
      y,
      candleW,
      gridTicks,
      axisStep,
      yMin,
      yMax,
      labelIndices,
      labelSet,
      sessions,
      sessionStarts,
      emaPath: buildPath(emaLine),
      vwapPath: buildPath(vwapLine),
    };
  }, [bars, emaLine, vwapLine, width]);

  const handleMove = (event) => {
    if (!geometry || !bars.length) return;
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    const px = ((event.clientX - rect.left) * geometry.W) / rect.width;
    const index = Math.floor((px - geometry.left) / geometry.step);
    if (index < 0 || index >= bars.length || px > geometry.left + geometry.innerW + geometry.step * 0.5) {
      setHover(null);
      return;
    }
    setHover(index);
  };

  const hoverIndex = hover !== null && hover >= 0 && hover < bars.length ? hover : null;
  const hoverBar = hoverIndex !== null ? bars[hoverIndex] : null;
  const tooltip = (() => {
    if (!geometry || hoverIndex === null) return null;
    const bar = bars[hoverIndex];
    const cx = geometry.x(hoverIndex);
    const tooltipWidth = 188;
    const left = cx < geometry.W / 2 ? Math.min(cx + 14, geometry.W - tooltipWidth - 6) : Math.max(cx - tooltipWidth - 14, 6);
    const top = 34;
    return {
      left,
      top,
      time: `${etDate(bar.t)} · ${etShort(bar.t)}`,
      open: money(bar.o),
      high: money(bar.h),
      low: money(bar.l),
      close: money(bar.c),
      volume: bar.v >= 1_000_000 ? `${(bar.v / 1_000_000).toFixed(2)}M` : bar.v >= 1000 ? `${(bar.v / 1000).toFixed(1)}K` : String(Math.round(bar.v)),
      ema: Number.isFinite(emaLine[hoverIndex]) ? money(emaLine[hoverIndex]) : '—',
      vwap: Number.isFinite(vwapLine[hoverIndex]) ? money(vwapLine[hoverIndex]) : '—',
    };
  })();

  return (
    <div className="chart-wrap" ref={wrapRef} onPointerMove={handleMove} onPointerLeave={() => setHover(null)}>
      {!stock || !geometry ? (
        <div className="chart-empty">
          <span className="chart-empty-icon">
            <BarChart3 size={22} />
          </span>
          <b>No chart data yet</b>
          <span>The 3-minute chart appears when the data feed returns bars for this symbol.</span>
        </div>
      ) : (
        <>
          <svg
            className="chart-svg"
            viewBox={`0 0 ${geometry.W} ${HEIGHT}`}
            width="100%"
            height={HEIGHT}
            role="img"
            aria-label={`Three-minute candlestick chart for ${stock.symbol} with EMA 9 and VWAP lines`}
          >
            {/* Earlier session shading */}
            {geometry.sessions.slice(0, -1).map((session) => (
              <rect
                key={`session-bg-${session.day}`}
                x={geometry.x(session.start) - geometry.step * 0.5}
                y={geometry.top}
                width={(session.end - session.start + 1) * geometry.step}
                height={geometry.innerH}
                fill="rgba(255,255,255,0.018)"
              />
            ))}

            {/* Horizontal grid and price axis */}
            {geometry.gridTicks.map((tick) => (
              <g key={`grid-${tick.value}`}>
                <line
                  x1={geometry.left}
                  x2={geometry.W - geometry.right}
                  y1={tick.y}
                  y2={tick.y}
                  stroke="rgba(235,245,232,0.065)"
                  strokeDasharray="2 5"
                />
                <text
                  x={geometry.W - geometry.right + 9}
                  y={tick.y + 3.2}
                  className="chart-axis-text"
                  textAnchor="start"
                >
                  {priceAxisLabel(tick.value, geometry.axisStep)}
                </text>
              </g>
            ))}

            {/* Session dividers */}
            {geometry.sessions.slice(1).map((session) => (
              <line
                key={`divider-${session.day}`}
                x1={geometry.x(session.start) - geometry.step * 0.5}
                x2={geometry.x(session.start) - geometry.step * 0.5}
                y1={geometry.top}
                y2={geometry.top + geometry.innerH}
                stroke="rgba(235,245,232,0.11)"
                strokeDasharray="3 5"
              />
            ))}

            {/* Hover guide */}
            {hoverIndex !== null && (
              <line
                x1={geometry.x(hoverIndex)}
                x2={geometry.x(hoverIndex)}
                y1={geometry.top}
                y2={geometry.top + geometry.innerH}
                stroke="rgba(235,245,232,0.22)"
                strokeDasharray="3 4"
              />
            )}

            {/* Candles */}
            <g>
              {bars.map((bar, index) => {
                const up = bar.c >= bar.o;
                const color = up ? 'var(--up)' : 'var(--down)';
                const cx = geometry.x(index);
                const bodyTop = geometry.y(Math.max(bar.o, bar.c));
                const bodyBottom = geometry.y(Math.min(bar.o, bar.c));
                const bodyHeight = Math.max(1.2, bodyBottom - bodyTop);
                return (
                  <g key={bar.t}>
                    <line
                      x1={cx}
                      x2={cx}
                      y1={geometry.y(bar.h)}
                      y2={geometry.y(bar.l)}
                      stroke={color}
                      strokeWidth="1"
                      opacity="0.78"
                    />
                    <rect
                      x={cx - geometry.candleW / 2}
                      y={bodyTop}
                      width={geometry.candleW}
                      height={bodyHeight}
                      rx={Math.min(1.3, geometry.candleW / 4)}
                      fill={color}
                      opacity={up ? 0.94 : 0.88}
                    />
                  </g>
                );
              })}
            </g>

            {/* Soft glow under the indicator lines */}
            <path d={geometry.emaPath} fill="none" stroke="var(--amber)" strokeWidth="6" opacity="0.08" strokeLinecap="round" strokeLinejoin="round" />
            <path d={geometry.vwapPath} fill="none" stroke="var(--blue)" strokeWidth="6" opacity="0.08" strokeLinecap="round" strokeLinejoin="round" />

            {/* EMA 9 and VWAP */}
            <path d={geometry.emaPath} fill="none" stroke="var(--amber)" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
            <path d={geometry.vwapPath} fill="none" stroke="var(--blue)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />

            {/* Latest indicator points */}
            {Number.isFinite(emaLine[bars.length - 1]) && (
              <circle
                cx={geometry.x(bars.length - 1)}
                cy={geometry.y(emaLine[bars.length - 1])}
                r="3.4"
                fill="var(--amber)"
                stroke="#0e1511"
                strokeWidth="1.8"
              />
            )}
            {Number.isFinite(vwapLine[bars.length - 1]) && (
              <circle
                cx={geometry.x(bars.length - 1)}
                cy={geometry.y(vwapLine[bars.length - 1])}
                r="3.4"
                fill="var(--blue)"
                stroke="#0e1511"
                strokeWidth="1.8"
              />
            )}

            {/* Alert markers: older crosses are rings, the newest one gets a label */}
            {markers.map((marker, markerIndex) => {
              const index = marker.index;
              if (!Number.isInteger(index) || index < 0 || index >= bars.length) return null;
              const bullish = marker.direction === 'bullish';
              const color = bullish ? 'var(--up)' : 'var(--down)';
              const value = Number.isFinite(emaLine[index]) ? emaLine[index] : bars[index].c;
              const cx = geometry.x(index);
              const cy = geometry.y(value);
              const isLatest = markerIndex === markers.length - 1;
              let label = null;
              if (isLatest) {
                const text = bullish ? 'Bullish cross' : 'Bearish cross';
                const labelW = text.length * 6.1 + 18;
                const lx = Math.min(Math.max(cx - labelW / 2, geometry.left + 2), geometry.W - geometry.right - labelW - 2);
                const proposedTop = cy - 36;
                const ly = Math.min(
                  Math.max(proposedTop < geometry.top + 2 ? cy + 18 : proposedTop, geometry.top + 2),
                  geometry.top + geometry.innerH - 22,
                );
                label = (
                  <g>
                    <rect
                      x={lx}
                      y={ly}
                      width={labelW}
                      height={20}
                      rx="6"
                      fill={color}
                      fillOpacity="0.16"
                      stroke={color}
                      strokeOpacity="0.42"
                    />
                    <text x={lx + labelW / 2} y={ly + 13.6} textAnchor="middle" className="chart-marker-text" fill={color}>
                      {text}
                    </text>
                  </g>
                );
              }
              return (
                <g key={`${marker.at}-${index}`}>
                  {label}
                  <circle cx={cx} cy={cy} r={isLatest ? 5.4 : 3.5} fill="#0e1511" stroke={color} strokeWidth={isLatest ? 2 : 1.6} />
                  {isLatest && <circle cx={cx} cy={cy} r="1.6" fill={color} />}
                </g>
              );
            })}

            {/* Time axis */}
            {geometry.labelIndices.map((index) => {
              const bar = bars[index];
              const isFirst = index === 0;
              const isLast = index === bars.length - 1;
              const atSessionStart = geometry.sessionStarts.has(index);
              const anchor = isFirst ? 'start' : isLast ? 'end' : 'middle';
              const labelX = isFirst
                ? Math.max(geometry.left, geometry.x(index) - geometry.step * 0.35)
                : isLast
                  ? geometry.x(index) + geometry.step * 0.42
                  : geometry.x(index);
              if (atSessionStart && !isLast) {
                return (
                  <g key={`label-${bar.t}`}>
                    <text x={labelX} y={HEIGHT - 13} textAnchor={anchor} className="chart-axis-text">
                      {etTimeNoZone(bar.t)}
                    </text>
                    <text x={labelX} y={HEIGHT - 2.5} textAnchor={anchor} className="chart-axis-text chart-axis-date">
                      {etDate(bar.t)}
                    </text>
                  </g>
                );
              }
              return (
                <text key={`label-${bar.t}`} x={labelX} y={HEIGHT - 8} textAnchor={anchor} className="chart-axis-text">
                  {etTimeNoZone(bar.t)}
                </text>
              );
            })}

            {/* Baseline */}
            <line
              x1={geometry.left}
              x2={geometry.W - geometry.right}
              y1={geometry.top + geometry.innerH}
              y2={geometry.top + geometry.innerH}
              stroke="rgba(235,245,232,0.08)"
            />
          </svg>

          {hoverBar && tooltip && (
            <div className="chart-tooltip" style={{ left: `${tooltip.left}px`, top: `${tooltip.top}px` }}>
              <div className="tt-head">
                <span>{tooltip.time}</span>
                <b>{etClock(hoverBar.t, false)}</b>
              </div>
              <div className="tt-row">
                <span>Open</span>
                <b>{tooltip.open}</b>
              </div>
              <div className="tt-row">
                <span>High</span>
                <b>{tooltip.high}</b>
              </div>
              <div className="tt-row">
                <span>Low</span>
                <b>{tooltip.low}</b>
              </div>
              <div className="tt-row">
                <span>Close</span>
                <b>{tooltip.close}</b>
              </div>
              <div className="tt-row">
                <span>Volume</span>
                <b>{tooltip.volume}</b>
              </div>
              <div className="tt-divider" />
              <div className="tt-row">
                <span>EMA 9</span>
                <b className="tt-ema">{tooltip.ema}</b>
              </div>
              <div className="tt-row">
                <span>VWAP</span>
                <b className="tt-vwap">{tooltip.vwap}</b>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default memo(CandleChart);
