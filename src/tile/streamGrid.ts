/*
Copyright 2026 Panzermaus

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

/** The space between streams, in pixels. Same as `gap` in SpotlightTile.module.css. */
export const STREAM_GAP = 8;

const ASPECT = 16 / 9;

/**
 * The size at which `count` streams fit together in the given space, as large as
 * possible: the best of every number of columns.
 */
export function streamGrid(
  count: number,
  width: number,
  height: number,
): { width: number; height: number } {
  let best = { width: 0, height: 0 };
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    const across = (width - STREAM_GAP * (columns - 1)) / columns;
    const down = (height - STREAM_GAP * (rows - 1)) / rows;
    const size = Math.floor(Math.min(across, down * ASPECT));
    if (size >= best.width)
      best = { width: size, height: Math.floor(size / ASPECT) };
  }
  return best;
}
