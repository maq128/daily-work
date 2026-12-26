'use strict';
const fs = require('fs');

const DEFAULTS = { width: 1440, height: 940, minWidth: 900, minHeight: 640 };

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function intersectionArea(a, b) {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return width * height;
}

function nearestDisplay(bounds, displays) {
  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.height / 2;
  let best = displays[0];
  let bestDistance = Infinity;
  for (const area of displays) {
    const nearestX = Math.min(Math.max(centerX, area.x), area.x + area.width);
    const nearestY = Math.min(Math.max(centerY, area.y), area.y + area.height);
    const distance = (centerX - nearestX) ** 2 + (centerY - nearestY) ** 2;
    if (distance < bestDistance) {
      best = area;
      bestDistance = distance;
    }
  }
  return best;
}

function normalize(saved, displays = [], options = {}) {
  const defaults = { ...DEFAULTS, ...options };
  const areas = displays.filter((area) => area && finite(area.x) && finite(area.y)
    && finite(area.width) && finite(area.height) && area.width > 0 && area.height > 0);
  if (!saved || !finite(saved.x) || !finite(saved.y)
    || !finite(saved.width) || !finite(saved.height)
    || saved.width <= 0 || saved.height <= 0) {
    return {
      width: defaults.width,
      height: defaults.height,
      isMaximized: Boolean(saved && saved.isMaximized),
    };
  }
  if (areas.length === 0) {
    return {
      x: Math.round(saved.x),
      y: Math.round(saved.y),
      width: Math.max(defaults.minWidth, Math.round(saved.width)),
      height: Math.max(defaults.minHeight, Math.round(saved.height)),
      isMaximized: Boolean(saved.isMaximized),
    };
  }
  let target = areas[0];
  let largest = -1;
  for (const area of areas) {
    const overlap = intersectionArea(saved, area);
    if (overlap > largest) {
      largest = overlap;
      target = area;
    }
  }
  if (largest <= 0) target = nearestDisplay(saved, areas);
  const width = Math.min(Math.max(Math.round(saved.width), defaults.minWidth), target.width);
  const height = Math.min(Math.max(Math.round(saved.height), defaults.minHeight), target.height);
  const x = Math.min(Math.max(Math.round(saved.x), target.x), target.x + target.width - width);
  const y = Math.min(Math.max(Math.round(saved.y), target.y), target.y + target.height - height);
  return { x, y, width, height, isMaximized: Boolean(saved.isMaximized) };
}

function load(file, displays, options) {
  try {
    return normalize(JSON.parse(fs.readFileSync(file, 'utf8')), displays, options);
  } catch {
    return normalize(null, displays, options);
  }
}

function save(file, window) {
  const bounds = window.getNormalBounds();
  fs.writeFileSync(file, JSON.stringify({
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
    isMaximized: window.isMaximized(),
  }, null, 2) + '\n', 'utf8');
}

module.exports = { DEFAULTS, normalize, load, save };
