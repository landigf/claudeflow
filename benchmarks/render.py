#!/usr/bin/env python3
"""Render the committed raw benchmark JSON; requires matplotlib."""
import json
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt

ROOT = Path(__file__).resolve().parents[1]
data = json.loads((ROOT / 'benchmarks/results/local-orchestration.json').read_text())
rows = data['results']
plt.rcParams.update({'font.family': 'DejaVu Sans', 'font.size': 11, 'svg.fonttype': 'none'})
fig, ax = plt.subplots(figsize=(11, 5.4), facecolor='#f7f8fa')
ax.set_facecolor('#f7f8fa')
indices = list(range(len(rows)))
ax.bar([i-.18 for i in indices], [r['p50_us'] for r in rows], width=.34, label='Median (p50)', color='#0f766e', zorder=3)
ax.bar([i+.18 for i in indices], [r['p95_us'] for r in rows], width=.34, label='95th percentile', color='#98abc0', zorder=3)
for i, row in enumerate(rows):
    for offset, key in [(-.18, 'p50_us'), (.18, 'p95_us')]:
        ax.text(i+offset, row[key]+2, f"{row[key]:.1f}", ha='center', va='bottom', fontsize=10, color='#172b42')
ax.set_xticks(indices, [f"{r['sequential_steps']} step" + ('s' if r['sequential_steps']>1 else '') for r in rows])
ax.set_ylabel('Pipeline elapsed time (µs)')
ax.set_ylim(0, max(r['p95_us'] for r in rows)*1.22)
ax.grid(axis='y', color='#dce2e7', zorder=0)
for spine in ax.spines.values(): spine.set_visible(False)
ax.tick_params(axis='both', length=0)
ax.legend(frameon=False, loc='upper left')
fig.text(.085, .94, 'ClaudeFlow: local orchestration cost', fontsize=21, fontweight='bold', color='#172b42')
fig.text(.085, .885, 'Input/output validation + context + trace generation · fixed mock responses', fontsize=11, color='#526376')
fig.text(.085, .065, f"1,000 timed runs per case · 100 warmups · {data['environment']['cpu']} · {data['environment']['node']}", fontsize=9, color='#526376')
fig.text(.085, .026, 'One process / one machine. No model, network, CLI startup or paid API calls. Raw samples and method are in benchmarks/.', fontsize=9, color='#526376')
fig.subplots_adjust(left=.085, right=.97, bottom=.16, top=.81)
for suffix in ['svg', 'png']:
    fig.savefig(ROOT / f'docs/images/local-orchestration.{suffix}', dpi=180)
svg = ROOT / 'docs/images/local-orchestration.svg'
svg.write_text('\n'.join(line.rstrip() for line in svg.read_text().splitlines()) + '\n')
