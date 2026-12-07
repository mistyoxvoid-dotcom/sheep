/**
 * Braille charts: 2 dots across and 4 down per character cell, which is the densest plot a terminal
 * cell can carry (8 samples per cell, 4x the resolution of block characters).
 */

/** Bit masks for one cell's 2x4 dots: dots 1,2,3,7 on the left; 4,5,6,8 on the right. */
const LEFT = [0x01, 0x02, 0x04, 0x40];
const RIGHT = [0x08, 0x10, 0x20, 0x80];

/**
 * Plots `values` into a chart `cols` cells wide and `rows` cells tall, top row first.
 * Consecutive samples are joined, so a sparse series still reads as a line rather than dots.
 */
export function brailleChart(values: number[], cols: number, rows: number): string[] {
  if (cols <= 0 || rows <= 0) return [];
  const width = cols * 2;
  const height = rows * 4;
  const plot: boolean[][] = Array.from({ length: height }, () => Array.from({ length: width }, () => false));
  const samples = values.filter((value) => Number.isFinite(value));
  if (samples.length === 0) return Array.from({ length: rows }, () => " ".repeat(cols));

  const min = Math.min(...samples);
  const max = Math.max(...samples);
  const span = max - min || Math.abs(max) || 1;

  const points = samples.map((value, index) => {
    const x = samples.length === 1 ? 0 : Math.round((index / (samples.length - 1)) * (width - 1));
    const ratio = (value - min) / span;
    // Braille draws downward: the largest value is the top row.
    const y = Math.max(0, Math.min(height - 1, Math.round((1 - ratio) * (height - 1))));
    return { x, y };
  });

  for (let index = 0; index < points.length; index += 1) {
    const point = points[index]!;
    set(plot, point.x, point.y);
    const previous = points[index - 1];
    if (!previous) continue;
    const steps = Math.max(Math.abs(point.x - previous.x), Math.abs(point.y - previous.y), 1);
    for (let step = 1; step <= steps; step += 1) {
      const x = Math.round(previous.x + ((point.x - previous.x) * step) / steps);
      const y = Math.round(previous.y + ((point.y - previous.y) * step) / steps);
      set(plot, x, y);
    }
  }

  const lines: string[] = [];
  for (let cellY = 0; cellY < rows; cellY += 1) {
    let line = "";
    for (let cellX = 0; cellX < cols; cellX += 1) {
      let mask = 0;
      for (let dotY = 0; dotY < 4; dotY += 1) {
        const y = cellY * 4 + dotY;
        if (plot[y]?.[cellX * 2]) mask |= LEFT[dotY]!;
        if (plot[y]?.[cellX * 2 + 1]) mask |= RIGHT[dotY]!;
      }
      line += mask === 0 ? " " : String.fromCharCode(0x2800 + mask);
    }
    lines.push(line.replace(/\s+$/, ""));
  }
  return lines;
}

/** A one-row sparkline, the form a table column or status line uses. */
export function brailleSparkline(values: number[], cols: number): string {
  return brailleChart(values, cols, 1)[0] ?? "";
}

function set(plot: boolean[][], x: number, y: number): void {
  const row = plot[y];
  if (row && x >= 0 && x < row.length) row[x] = true;
}

/** Value formatting shared by the pane and the CLI, so both read the same. */
export function formatSigned(value: number, digits = 2, suffix = ""): string {
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(digits)}${suffix}`;
}
