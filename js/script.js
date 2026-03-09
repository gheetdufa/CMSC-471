// ════════════════════════════════════════════════════════════════
// Global State
// ════════════════════════════════════════════════════════════════
let data = [];
let countyGeo, stateGeo;
let metric = 'cs'; // 'cs' or 'sl'
let selectedCounty = null;
let brushedFips = new Set();
let hoveredFips = null;

const raceLabels = { all:'All (Pooled)', W:'White', B:'Black', H:'Hispanic', A:'Asian', I:'AIAN' };
const raceColors = { W:'#58a6ff', B:'#f78166', H:'#7ee787', A:'#d2a8ff', I:'#e3b341' };
const raceOrder = ['W','B','H','A','I'];

// Color scales
const csColorScale = d3.scaleSequential(d3.interpolateRdYlBu).domain([590, 760]);
const slColorScale = d3.scaleSequential(t => d3.interpolateYlOrRd(1 - t)).domain([0, 25000]);

function getColorScale() { return metric === 'cs' ? csColorScale : slColorScale; }

// ════════════════════════════════════════════════════════════════
// Data Access Helpers
// ════════════════════════════════════════════════════════════════
function getDataKey() {
  const race = document.getElementById('sel-race').value;
  const pctile = document.getElementById('sel-pctile').value;
  const m = metric === 'cs' ? 'c' : 's';

  if (race === 'all' && pctile === 'all') return metric;
  if (race === 'all' && pctile !== 'all') return m + 'p' + pctile;
  if (race !== 'all' && pctile === 'all') return m + race;
  return m + race + pctile;
}

function getValue(d) {
  const key = getDataKey();
  return d[key] != null ? d[key] : null;
}

function getMetricLabel() {
  return metric === 'cs' ? 'Credit Score' : 'Student Loan Balance';
}

function getScatterKeys() {
  const race = document.getElementById('sel-race').value;
  const pctile = document.getElementById('sel-pctile').value;
  if (race === 'all' && pctile === 'all') return { csKey: 'cs', slKey: 'sl' };
  if (race === 'all') return { csKey: 'cp' + pctile, slKey: 'sp' + pctile };
  if (pctile === 'all') return { csKey: 'c' + race, slKey: 's' + race };
  return { csKey: 'c' + race + pctile, slKey: 's' + race + pctile };
}

function formatVal(v) {
  if (v == null) return 'N/A';
  return metric === 'cs' ? v.toFixed(0) : '$' + d3.format(',')(Math.round(v));
}

// ════════════════════════════════════════════════════════════════
// Tooltip
// ════════════════════════════════════════════════════════════════
const tooltip = d3.select('#tooltip');

function showTooltip(event, d) {
  const val = getValue(d);
  const race = document.getElementById('sel-race').value;
  const pctile = document.getElementById('sel-pctile').value;
  let html = `<div class="tt-title">${d.n}, ${d.s}</div>`;
  html += `<div class="tt-row"><span class="tt-label">${getMetricLabel()}</span><span class="tt-val">${formatVal(val)}</span></div>`;

  // Show both metrics
  if (metric === 'cs' && d.sl != null) {
    html += `<div class="tt-row"><span class="tt-label">Student Loan</span><span class="tt-val">$${d3.format(',')(Math.round(d.sl))}</span></div>`;
  } else if (metric === 'sl' && d.cs != null) {
    html += `<div class="tt-row"><span class="tt-label">Credit Score</span><span class="tt-val">${d.cs.toFixed(0)}</span></div>`;
  }

  // If pooled, show race breakdown preview
  if (race === 'all' && pctile === 'all') {
    html += '<hr class="tt-divider">';
    raceOrder.forEach(r => {
      const csVal = d['c' + r];
      const slVal = d['s' + r];
      const showVal = metric === 'cs' ? csVal : slVal;
      if (showVal != null) {
        html += `<div class="tt-row"><span class="tt-label" style="color:${raceColors[r]}">${raceLabels[r]}</span><span class="tt-val">${formatVal(showVal)}</span></div>`;
      }
    });
  }

  tooltip.html(html).classed('visible', true);
  positionTooltip(event);
}

function positionTooltip(event) {
  const tt = tooltip.node();
  const w = tt.offsetWidth, h = tt.offsetHeight;
  let x = event.clientX + 14, y = event.clientY - 10;
  if (x + w > window.innerWidth - 10) x = event.clientX - w - 14;
  if (y + h > window.innerHeight - 10) y = window.innerHeight - h - 10;
  if (y < 10) y = 10;
  tooltip.style('left', x + 'px').style('top', y + 'px');
}

function hideTooltip() {
  tooltip.classed('visible', false);
}

// ════════════════════════════════════════════════════════════════
// Legend
// ════════════════════════════════════════════════════════════════
function updateLegend() {
  const canvas = document.getElementById('legend-gradient');
  canvas.width = 200;
  canvas.height = 12;
  const ctx = canvas.getContext('2d');
  const scale = getColorScale();
  const [dMin, dMax] = scale.domain();
  for (let i = 0; i < 200; i++) {
    const val = dMin + (dMax - dMin) * (i / 199);
    ctx.fillStyle = scale(val);
    ctx.fillRect(i, 0, 1, 12);
  }
  document.getElementById('legend-min').textContent = metric === 'cs' ? '590' : '$0';
  document.getElementById('legend-max').textContent = metric === 'cs' ? '760' : '$25k';
}

// ════════════════════════════════════════════════════════════════
// MAP
// ════════════════════════════════════════════════════════════════
let mapSvg, mapG, mapProjection, mapPath, mapZoom, mapInitialTransform;
const dataByFips = new Map();

function initMap() {
  const container = document.getElementById('map-container');
  const width = container.clientWidth;
  const height = container.clientHeight;

  mapSvg = d3.select('#map-container').append('svg')
    .attr('width', width).attr('height', height);

  // The pre-projected atlas is 975×610; scale to fit our container
  const baseW = 975, baseH = 610;
  const scale = Math.min(width / baseW, height / baseH);
  const tx = (width - baseW * scale) / 2;
  const ty = (height - baseH * scale) / 2;

  mapG = mapSvg.append('g')
    .attr('transform', `translate(${tx},${ty}) scale(${scale})`);

  // mapPath is already set to d3.geoPath() (no projection) in init()

  // Zoom
  mapZoom = d3.zoom()
    .scaleExtent([1, 12])
    .on('zoom', (event) => {
      mapG.attr('transform', event.transform);
    });
  mapInitialTransform = d3.zoomIdentity.translate(tx, ty).scale(scale);
  mapSvg.call(mapZoom)
    .call(mapZoom.transform, mapInitialTransform);

  // Counties
  mapG.selectAll('.county')
    .data(countyGeo.features)
    .join('path')
    .attr('class', 'county')
    .attr('d', mapPath)
    .attr('data-fips', d => String(d.id).padStart(5, '0'))
    .on('mouseover', onCountyHover)
    .on('mousemove', (event) => positionTooltip(event))
    .on('mouseout', onCountyOut)
    .on('click', onCountyClick);

  // State borders
  mapG.append('path')
    .datum(stateGeo)
    .attr('class', 'state-border')
    .attr('d', mapPath);
}

function updateMap() {
  const scale = getColorScale();
  const race = document.getElementById('sel-race').value;
  const pctile = document.getElementById('sel-pctile').value;

  let titleSuffix = '';
  if (race !== 'all') titleSuffix += ' — ' + raceLabels[race];
  if (pctile !== 'all') titleSuffix += ' · P' + pctile + ' Income';

  document.getElementById('map-title').textContent =
    `County Map: ${metric === 'cs' ? 'Avg. Credit Score' : 'Avg. Student Loan'}${titleSuffix}`;

  mapG.selectAll('.county')
    .attr('fill', function() {
      const fips = this.getAttribute('data-fips');
      const d = dataByFips.get(fips);
      if (!d) return '#1c2333';
      const v = getValue(d);
      return v != null ? scale(v) : '#1c2333';
    })
    .classed('dimmed', function() {
      if (brushedFips.size === 0) return false;
      return !brushedFips.has(this.getAttribute('data-fips'));
    })
    .classed('highlighted', function() {
      return this.getAttribute('data-fips') === hoveredFips;
    });
}

function onCountyHover(event, geoD) {
  const fips = String(geoD.id).padStart(5, '0');
  const d = dataByFips.get(fips);
  if (!d) return;
  hoveredFips = fips;
  showTooltip(event, d);
  updateHighlights();
}

function onCountyOut() {
  hoveredFips = null;
  hideTooltip();
  updateHighlights();
}

function onCountyClick(event, geoD) {
  const fips = String(geoD.id).padStart(5, '0');
  const d = dataByFips.get(fips);
  if (!d) return;
  selectedCounty = d;
  updateDetail();
}

// ════════════════════════════════════════════════════════════════
// SCATTERPLOT
// ════════════════════════════════════════════════════════════════
let scatterSvg, scatterG, sx, sy, scatterMargin, scatterWidth, scatterHeight, scatterBrush;

function initScatter() {
  const container = document.getElementById('scatter-container');
  const w = container.clientWidth;
  const h = container.clientHeight;
  scatterMargin = { top: 12, right: 16, bottom: 38, left: 52 };
  scatterWidth = w - scatterMargin.left - scatterMargin.right;
  scatterHeight = h - scatterMargin.top - scatterMargin.bottom;

  scatterSvg = d3.select('#scatter-container').append('svg')
    .attr('width', w).attr('height', h);

  scatterG = scatterSvg.append('g')
    .attr('transform', `translate(${scatterMargin.left},${scatterMargin.top})`);

  sx = d3.scaleLinear().range([0, scatterWidth]);
  sy = d3.scaleLinear().range([scatterHeight, 0]);

  // Axes
  scatterG.append('g').attr('class', 'axis x-axis').attr('transform', `translate(0,${scatterHeight})`);
  scatterG.append('g').attr('class', 'axis y-axis');

  // Axis labels
  scatterG.append('text').attr('class', 'axis-label x-label')
    .attr('x', scatterWidth / 2).attr('y', scatterHeight + 32).attr('text-anchor', 'middle');
  scatterG.append('text').attr('class', 'axis-label y-label')
    .attr('transform', 'rotate(-90)')
    .attr('x', -scatterHeight / 2).attr('y', -40).attr('text-anchor', 'middle');

  // Reference lines group
  scatterG.append('g').attr('class', 'annotation-group');

  // Brush
  scatterBrush = d3.brush()
    .extent([[0, 0], [scatterWidth, scatterHeight]])
    .on('brush', onBrush)
    .on('end', onBrushEnd);

  scatterG.append('g').attr('class', 'brush-layer').call(scatterBrush);
}

function updateScatter() {
  const { csKey, slKey } = getScatterKeys();
  const filtered = data.filter(d => d[csKey] != null && d[slKey] != null);
  const scale = getColorScale();

  sx.domain(d3.extent(filtered, d => d[csKey])).nice();
  sy.domain(d3.extent(filtered, d => d[slKey])).nice();

  scatterG.select('.x-axis').transition().duration(300).call(d3.axisBottom(sx).ticks(6));
  scatterG.select('.y-axis').transition().duration(300).call(d3.axisLeft(sy).ticks(6).tickFormat(d => '$' + d3.format('.0s')(d)));

  const race = document.getElementById('sel-race').value;
  const pctile = document.getElementById('sel-pctile').value;
  let filterSuffix = '';
  if (race !== 'all') filterSuffix += ' (' + raceLabels[race] + ')';
  if (pctile !== 'all') filterSuffix += ' P' + pctile;
  scatterG.select('.x-label').text('Credit Score' + filterSuffix);
  scatterG.select('.y-label').text('Student Loan Balance' + filterSuffix);

  // Reference lines
  const avgCS = d3.mean(filtered, d => d[csKey]);
  const avgSL = d3.mean(filtered, d => d[slKey]);
  const anno = scatterG.select('.annotation-group');
  anno.selectAll('*').remove();
  anno.append('line').attr('x1', sx(avgCS)).attr('x2', sx(avgCS)).attr('y1', 0).attr('y2', scatterHeight);
  anno.append('line').attr('x1', 0).attr('x2', scatterWidth).attr('y1', sy(avgSL)).attr('y2', sy(avgSL));
  anno.append('text').attr('x', sx(avgCS) + 4).attr('y', 10).text(`Avg: ${avgCS.toFixed(0)}`);
  anno.append('text').attr('x', scatterWidth - 4).attr('y', sy(avgSL) - 4)
    .attr('text-anchor', 'end').text(`Avg: $${d3.format(',')(Math.round(avgSL))}`);

  // Dots
  const dots = scatterG.selectAll('.dot').data(filtered, d => d.f);
  dots.exit().remove();
  const enter = dots.enter().append('circle').attr('class', 'dot').attr('r', 0);
  enter.merge(dots)
    .on('mouseover', (event, d) => { hoveredFips = d.f; showTooltip(event, d); updateHighlights(); })
    .on('mousemove', (event) => positionTooltip(event))
    .on('mouseout', () => { hoveredFips = null; hideTooltip(); updateHighlights(); })
    .on('click', (event, d) => { selectedCounty = d; updateDetail(); })
    .transition().duration(400)
    .attr('cx', d => sx(d[csKey]))
    .attr('cy', d => sy(d[slKey]))
    .attr('r', 2.8)
    .attr('fill', d => {
      const v = getValue(d);
      return v != null ? scale(v) : '#333';
    })
    .attr('opacity', 0.7);
}

function onBrush(event) {
  if (!event.selection) return;
  const [[x0, y0], [x1, y1]] = event.selection;
  const { csKey, slKey } = getScatterKeys();
  brushedFips = new Set();
  data.forEach(d => {
    if (d[csKey] == null || d[slKey] == null) return;
    const px = sx(d[csKey]), py = sy(d[slKey]);
    if (px >= x0 && px <= x1 && py >= y0 && py <= y1) {
      brushedFips.add(d.f);
    }
  });
  updateHighlights();
}

function onBrushEnd(event) {
  if (!event.selection) {
    brushedFips = new Set();
    updateHighlights();
  }
}

// ════════════════════════════════════════════════════════════════
// DETAIL BAR CHART
// ════════════════════════════════════════════════════════════════
let detailSvg, detailG, detailMargin, detailWidth, detailHeight;

function initDetail() {
  const container = document.getElementById('detail-container');
  const w = container.clientWidth;
  const h = container.clientHeight;
  detailMargin = { top: 8, right: 16, bottom: 24, left: 52 };
  detailWidth = w - detailMargin.left - detailMargin.right;
  detailHeight = h - detailMargin.top - detailMargin.bottom;

  detailSvg = d3.select('#detail-container').append('svg')
    .attr('width', w).attr('height', h);

  detailG = detailSvg.append('g')
    .attr('transform', `translate(${detailMargin.left},${detailMargin.top})`);
}

function updateDetail() {
  const d = selectedCounty;
  if (!d) return;

  document.getElementById('no-detail-msg').style.display = 'none';
  document.getElementById('detail-title').textContent = `${d.n}, ${d.s}`;
  document.getElementById('detail-hint').textContent = getMetricLabel();

  const m = metric === 'cs' ? 'c' : 's';
  const pctile = document.getElementById('sel-pctile').value;

  const bars = raceOrder.map(r => {
    let key;
    if (pctile === 'all') key = m + r;
    else key = m + r + pctile;
    return { race: r, label: raceLabels[r], value: d[key], color: raceColors[r] };
  }).filter(b => b.value != null);

  detailG.selectAll('*').remove();

  if (bars.length === 0) {
    detailG.append('text')
      .attr('x', detailWidth / 2).attr('y', detailHeight / 2)
      .attr('text-anchor', 'middle').attr('fill', '#8b949e').attr('font-size', 12)
      .text('No racial breakdown data for this selection.');
    return;
  }

  const y = d3.scaleBand().domain(bars.map(b => b.label)).range([0, detailHeight]).padding(0.25);
  const x = d3.scaleLinear()
    .domain([metric === 'cs' ? 550 : 0, d3.max(bars, b => b.value) * 1.1])
    .range([0, detailWidth]);

  // Bars
  detailG.selectAll('.bar')
    .data(bars)
    .join('rect')
    .attr('class', 'bar')
    .attr('y', b => y(b.label))
    .attr('height', y.bandwidth())
    .attr('x', 0)
    .attr('width', 0)
    .attr('fill', b => b.color)
    .attr('rx', 3)
    .transition().duration(400)
    .attr('width', b => Math.max(0, x(b.value)));

  // Labels
  detailG.selectAll('.bar-label')
    .data(bars)
    .join('text')
    .attr('class', 'bar-label')
    .attr('y', b => y(b.label) + y.bandwidth() / 2 + 4)
    .attr('x', b => Math.max(0, x(b.value)) + 6)
    .text(b => formatVal(b.value))
    .attr('opacity', 0)
    .transition().delay(200).duration(200)
    .attr('opacity', 1);

  // Y axis
  detailG.append('g').attr('class', 'axis')
    .call(d3.axisLeft(y).tickSize(0).tickPadding(8))
    .select('.domain').remove();
}

// ════════════════════════════════════════════════════════════════
// HIGHLIGHTING (linked across views)
// ════════════════════════════════════════════════════════════════
function updateHighlights() {
  const hasBrush = brushedFips.size > 0;
  const hasHover = hoveredFips != null;

  // Map
  mapG.selectAll('.county')
    .classed('dimmed', function() {
      if (!hasBrush) return false;
      return !brushedFips.has(this.getAttribute('data-fips'));
    })
    .classed('highlighted', function() {
      return this.getAttribute('data-fips') === hoveredFips;
    });

  // Scatter
  scatterG.selectAll('.dot')
    .classed('dimmed', d => {
      if (!hasBrush) return false;
      return !brushedFips.has(d.f);
    })
    .classed('highlighted', d => d.f === hoveredFips)
    .attr('r', d => d.f === hoveredFips ? 6 : 2.8);
}

// ════════════════════════════════════════════════════════════════
// GLOBAL CONTROLS
// ════════════════════════════════════════════════════════════════
function setMetric(m) {
  metric = m;
  document.getElementById('btn-cs').classList.toggle('active', m === 'cs');
  document.getElementById('btn-sl').classList.toggle('active', m === 'sl');
  updateViz();
}

function updateViz() {
  // Clear brush when filters change since scatter axes will shift
  brushedFips = new Set();
  if (scatterBrush && scatterG) {
    scatterBrush.move(scatterG.select('.brush-layer'), null);
  }
  updateLegend();
  updateMap();
  updateScatter();
  if (selectedCounty) updateDetail();
}

function resetAll() {
  document.getElementById('sel-race').value = 'all';
  document.getElementById('sel-pctile').value = 'all';
  brushedFips = new Set();
  hoveredFips = null;
  selectedCounty = null;
  document.getElementById('no-detail-msg').style.display = 'block';
  document.getElementById('detail-title').textContent = 'Racial Breakdown';
  document.getElementById('detail-hint').textContent = 'Click a county';
  detailG.selectAll('*').remove();
  // Reset zoom to original fit
  mapSvg.transition().duration(500).call(mapZoom.transform, mapInitialTransform);
  // Clear brush
  scatterBrush.move(scatterG.select('.brush-layer'), null);
  updateViz();
}

// ════════════════════════════════════════════════════════════════
// INIT
// ════════════════════════════════════════════════════════════════
async function init() {
  const overlay = document.getElementById('loading-overlay');
  const loadingMsg = document.getElementById('loading-msg');
  try {
    const [rawData, us] = await Promise.all([
      d3.json('data/data.json'),
      d3.json('https://cdn.jsdelivr.net/npm/us-atlas@3/counties-albers-10m.json')
    ]);

    data = rawData;
    data.forEach(d => dataByFips.set(d.f, d));

    countyGeo = topojson.feature(us, us.objects.counties);
    stateGeo = topojson.mesh(us, us.objects.states, (a, b) => a !== b);

    // Pre-projected atlas: no projection needed
    mapPath = d3.geoPath();

    initMap();
    initScatter();
    initDetail();
    updateLegend();
    updateMap();
    updateScatter();

    overlay.classList.add('hidden');
  } catch (err) {
    console.error('Init error:', err);
    const spinner = overlay.querySelector('.spinner');
    if (spinner) spinner.remove();
    loadingMsg.style.color = 'var(--danger)';
    loadingMsg.textContent = 'Failed to load data: ' + err.message;
  }
}

init();