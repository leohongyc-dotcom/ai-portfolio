(function () {
  'use strict';

  const root = document.getElementById('story-root');
  if (!root) return;

  const dataUrl = root.dataset.src || '/data/spark-story.json';
  let story = null;
  let activeTab = 'profile';
  let profileIndex = 0;
  let selectedStep = 0;
  let perfMetric = 'runtime_ms';

  const esc = (value) =>
    String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));

  const fmtInt = (value) => {
    const number = Number(value);
    return Number.isFinite(number) ? number.toLocaleString('zh-CN') : '—';
  };

  const fmtNum = (value) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return '—';
    const digits = Math.abs(number) >= 100 ? 0 : Math.abs(number) >= 10 ? 1 : 2;
    return number.toLocaleString('zh-CN', { maximumFractionDigits: digits });
  };

  const fmtMs = (value) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return '—';
    if (number >= 1000) return `${(number / 1000).toFixed(2)} s`;
    return `${Math.round(number)} ms`;
  };

  const fmtBytes = (value) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return '—';
    if (number < 1024) return `${number} B`;
    if (number < 1024 * 1024) return `${(number / 1024).toFixed(1)} KB`;
    return `${(number / 1024 / 1024).toFixed(2)} MB`;
  };

  const pct = (value) => {
    const number = Number(value);
    return Number.isFinite(number) ? `${(number * 100).toFixed(1)}%` : '—';
  };

  const fmtDate = (value) => {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  };

  const valueText = (value) => {
    if (value === null || value === undefined) return 'NULL';
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
  };

  const shortRunId = (id) => (id ? String(id).split('-').pop() : '—');

  function profileList() {
    const list = Array.isArray(story.sources) ? story.sources.slice() : [];
    if (story.output) {
      list.push(Object.assign({}, story.output, { name: 'output' }));
    }
    return list;
  }

  function renderShell() {
    const run = story.run || {};
    const quality = story.quality || {};
    const env = story.environment || {};
    const project = story.project || {};
    const firstSource = (story.sources || [])[0] || {};
    const failure = story.quality_failure;

    root.innerHTML = `
      <div class="story-summary" aria-label="运行摘要">
        <div><span>输入源数据</span><strong>${fmtInt(firstSource.rows)}</strong></div>
        <div><span>输出结果行数</span><strong>${fmtInt(run.output_rows)}</strong></div>
        <div><span>正常场景质量违规</span><strong>${fmtInt(quality.quarantined_rows || 0)}</strong></div>
        <div><span>本次运行耗时</span><strong>${fmtMs(run.duration_ms)}</strong></div>
      </div>
      <p class="story-provenance">
        run <code>${esc(shortRunId(run.run_id))}</code>
        · Spark ${esc(env.spark_version || '—')}
        · ${esc(env.master || '—')}
        · commit <code>${esc((project.commit || '—').slice(0, 7))}</code>
        · 导出时间 ${esc(fmtDate(story.generated_at))}
        ${failure ? ` · 异常演练：${fmtInt(failure.quarantine_rows)} 行进入隔离区，sink ${failure.sink_blocked ? '已阻断' : '未阻断'}` : ''}
      </p>
      <div class="story-tabs" role="tablist" aria-label="数据故事视图">
        ${tabButton('profile', '数据画像')}
        ${tabButton('trace', '处理链路')}
        ${tabButton('quality', '质量结果')}
        ${tabButton('performance', '性能对照')}
        ${tabButton('failure', '异常演练')}
      </div>
      <div id="story-panel" class="story-panel" role="tabpanel"></div>
    `;
  }

  function tabButton(key, label) {
    const active = key === activeTab;
    return `<button type="button" class="story-tab${active ? ' is-active' : ''}" role="tab"
      aria-selected="${active}" data-story-tab="${key}">${esc(label)}</button>`;
  }

  function setActiveTab(tab) {
    activeTab = tab;
    root.querySelectorAll('[data-story-tab]').forEach((button) => {
      const active = button.dataset.storyTab === tab;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
    });
    renderPanel();
  }

  function renderPanel() {
    const panel = root.querySelector('#story-panel');
    if (!panel) return;
    if (activeTab === 'profile') panel.innerHTML = renderProfile();
    else if (activeTab === 'trace') panel.innerHTML = renderTrace();
    else if (activeTab === 'quality') panel.innerHTML = renderQuality();
    else if (activeTab === 'performance') panel.innerHTML = renderPerformance();
    else if (activeTab === 'failure') panel.innerHTML = renderFailure();
  }

  function renderProfile() {
    const profiles = profileList();
    if (!profiles.length) return `<p class="story-empty">没有数据画像。</p>`;
    profileIndex = Math.min(profileIndex, profiles.length - 1);
    const profile = profiles[profileIndex];
    const nav = profiles
      .map((item, index) => {
        const label = item.name === 'output' ? '输出结果' : item.name;
        return `<button type="button" class="story-subtab${index === profileIndex ? ' is-active' : ''}"
          data-profile-index="${index}">${esc(label)} <span>${fmtInt(item.rows)} 行</span></button>`;
      })
      .join('');
    return `
      <div class="story-subnav">${nav}</div>
      <div class="story-profile-head">
        <div>
          <h3>${esc(profile.name === 'output' ? '处理结果表' : profile.name)}</h3>
          <p class="story-muted">${esc(profile.path || '')} · ${esc(profile.type || '')} · ${fmtInt(profile.columns_count)} 列</p>
        </div>
        <div class="story-profile-numbers">
          <div><strong>${fmtInt(profile.rows)}</strong><span>行数</span></div>
          <div><strong>${fmtInt(profile.columns_count)}</strong><span>列数</span></div>
        </div>
      </div>
      ${renderSchema(profile)}
      ${renderProfileCharts(profile)}
      ${renderProfileTable(profile)}
      ${renderSamples(profile)}
    `;
  }

  function renderSchema(profile) {
    const schema = profile.schema || [];
    if (!schema.length) return '';
    return `
      <details class="story-details" open>
        <summary>字段 Schema（${schema.length} 列）</summary>
        <div class="story-schema">
          ${schema.map((field) => `<code>${esc(field.name)}: ${esc(field.type)}</code>`).join('')}
        </div>
      </details>
    `;
  }

  function chartColumns(profile) {
    const columns = profile.columns || [];
    const histCols = columns.filter((col) => Array.isArray(col.histogram) && col.histogram.length > 1).slice(0, 2);
    const priority = ['merchant_id', 'status', 'category', 'city', 'branch_id'];
    const topCols = columns
      .filter((col) => Array.isArray(col.top_values) && col.top_values.length > 1)
      .sort((a, b) => {
        const aPriority = priority.indexOf(a.name);
        const bPriority = priority.indexOf(b.name);
        if (aPriority !== bPriority) {
          if (aPriority === -1) return 1;
          if (bPriority === -1) return -1;
          return aPriority - bPriority;
        }
        return (b.top_values[0]?.share || 0) - (a.top_values[0]?.share || 0);
      })
      .slice(0, 4);
    return { histCols, topCols };
  }

  function renderProfileCharts(profile) {
    const { histCols, topCols } = chartColumns(profile);
    if (!histCols.length && !topCols.length) return '';
    return `
      <div class="story-chart-grid">
        ${histCols.map((col) => renderHistogram(col, profile)).join('')}
        ${topCols.map(renderTopValues).join('')}
      </div>
      <p class="table-note">图表由上面的实际列统计生成；低基数字段展示 Top 值，高基数字段保留统计表。</p>
    `;
  }

  function renderHistogram(col, profile) {
    const buckets = col.histogram || [];
    const maxCount = Math.max(1, ...buckets.map((item) => Number(item.count) || 0));
    const width = 420;
    const height = 150;
    const padLeft = 8;
    const padRight = 8;
    const padTop = 12;
    const padBottom = 26;
    const innerWidth = width - padLeft - padRight;
    const innerHeight = height - padTop - padBottom;
    const gap = 3;
    const barWidth = Math.max(2, innerWidth / buckets.length - gap);
    const bars = buckets
      .map((bucket, index) => {
        const count = Number(bucket.count) || 0;
        const barHeight = count > 0 ? Math.max(2, (count / maxCount) * innerHeight) : 0;
        const x = padLeft + index * (innerWidth / buckets.length) + gap / 2;
        const y = padTop + innerHeight - barHeight;
        const label = `${fmtNum(bucket.lower)} – ${fmtNum(bucket.upper)}: ${fmtInt(count)} 行`;
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(1, barWidth).toFixed(1)}"
          height="${barHeight.toFixed(1)}" rx="2" class="story-hist-bar"><title>${esc(label)}</title></rect>`;
      })
      .join('');
    const quantileText = col.quantiles
      ? `P25 ${fmtNum(col.quantiles.p25)} · 中位数 ${fmtNum(col.quantiles.p50)} · P75 ${fmtNum(col.quantiles.p75)}`
      : '';
    const nonNull = Math.max(0, (Number(profile.rows) || 0) - (Number(col.null_count) || 0));
    return `
      <figure class="story-chart">
        <figcaption>
          <strong>${esc(col.name)}</strong>
          <span>数值分布 · ${fmtNum(col.min)} ~ ${fmtNum(col.max)}</span>
        </figcaption>
        <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(col.name)} 数值分布直方图">
          <line x1="${padLeft}" y1="${padTop + innerHeight}" x2="${width - padRight}" y2="${padTop + innerHeight}" class="story-axis"></line>
          ${bars}
          <text x="${padLeft}" y="${height - 6}" class="story-axis-label">${esc(fmtNum(col.min))}</text>
          <text x="${width - padRight}" y="${height - 6}" text-anchor="end" class="story-axis-label">${esc(fmtNum(col.max))}</text>
        </svg>
        <p class="story-chart-note">非空 ${fmtInt(nonNull)} 行 · 均值 ${fmtNum(col.mean)}${quantileText ? ` · ${esc(quantileText)}` : ''}</p>
      </figure>
    `;
  }

  function renderTopValues(col) {
    const values = col.top_values || [];
    const maxCount = Math.max(1, ...values.map((item) => Number(item.count) || 0));
    const rows = values
      .map((item) => {
        const widthPct = Math.max(2, ((Number(item.count) || 0) / maxCount) * 100);
        return `
          <div class="story-bar-row">
            <span class="story-bar-label" title="${esc(valueText(item.value))}">${esc(valueText(item.value))}</span>
            <div class="story-bar-track"><div class="story-bar-fill" style="width:${widthPct.toFixed(1)}%"></div></div>
            <span class="story-bar-value">${fmtInt(item.count)} · ${pct(item.share)}</span>
          </div>`;
      })
      .join('');
    return `
      <figure class="story-chart">
        <figcaption>
          <strong>${esc(col.name)}</strong>
          <span>Top ${values.length} 取值 · 唯一值约 ${fmtInt(col.distinct_count)}</span>
        </figcaption>
        <div class="story-bars">${rows}</div>
      </figure>
    `;
  }

  function renderProfileTable(profile) {
    const columns = profile.columns || [];
    if (!columns.length) return '';
    const rows = columns
      .map((col) => {
        let summary = '—';
        if (col.histogram && col.min !== null && col.min !== undefined) {
          summary = `${fmtNum(col.min)} ~ ${fmtNum(col.max)}，均值 ${fmtNum(col.mean)}`;
        } else if (col.top_values && col.top_values.length) {
          const first = col.top_values[0];
          summary = `Top: ${valueText(first.value)}（${pct(first.share)}）`;
        }
        const nullClass = Number(col.null_rate) > 0 ? 'story-warn-text' : '';
        return `
          <tr>
            <td><code>${esc(col.name)}</code></td>
            <td><code>${esc(col.type)}</code></td>
            <td class="${nullClass}">${pct(col.null_rate)}</td>
            <td>${fmtInt(col.distinct_count)}</td>
            <td>${esc(summary)}</td>
          </tr>`;
      })
      .join('');
    return `
      <div class="table-wrap story-table-wrap">
        <table class="data-table story-table">
          <thead>
            <tr><th>字段</th><th>类型</th><th>空值率</th><th>Distinct（近似）</th><th>统计摘要</th></tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  function renderSamples(profile) {
    const samples = profile.samples || [];
    if (!samples.length) return '';
    const headers = Object.keys(samples[0]);
    const head = headers.map((key) => `<th>${esc(key)}</th>`).join('');
    const body = samples
      .map((sample) => `<tr>${headers.map((key) => `<td>${esc(valueText(sample[key]))}</td>`).join('')}</tr>`)
      .join('');
    return `
      <details class="story-details">
        <summary>样例行（前 ${samples.length} 行，保留空值）</summary>
        <div class="table-wrap story-table-wrap">
          <table class="data-table story-table story-samples"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
        </div>
      </details>
    `;
  }

  function renderTrace() {
    const trace = story.trace || [];
    if (!trace.length) return `<p class="story-empty">没有执行步骤记录。</p>`;
    selectedStep = Math.min(selectedStep, trace.length - 1);
    const step = trace[selectedStep];
    const sourceRows = (story.sources || []).map((source) => `${source.name}: ${fmtInt(source.rows)} 行`).join(' · ');
    const maxRows = Math.max(
      1,
      ...(story.sources || []).map((item) => Number(item.rows) || 0),
      ...trace.map((item) => Number(item.rows_out) || 0)
    );
    const timings = (story.timings || [])
      .map((item) => `<span class="story-timing">${esc(item.label)} <strong>${fmtMs(item.duration_ms)}</strong></span>`)
      .join('');

    const cards = trace
      .map((item, index) => {
        const active = index === selectedStep;
        const rowsOut = Number(item.rows_out);
        const inputEntries = Object.entries(item.input_rows || {});
        const primaryInput = inputEntries.length ? Number(inputEntries[0][1]) || 0 : 0;
        const multiInput = inputEntries.length > 1;
        const delta = primaryInput - rowsOut;
        let deltaText = '±0';
        let deltaClass = 'flat';
        if (Number.isFinite(delta)) {
          if (delta > 0) {
            deltaText = `-${fmtInt(delta)}`;
            deltaClass = 'drop';
          } else if (delta < 0) {
            deltaText = `+${fmtInt(Math.abs(delta))}`;
            deltaClass = 'grow';
          }
        }
        const inputText = multiInput
          ? inputEntries.map(([name, count]) => `${name} ${fmtInt(count)}`).join(' + ')
          : inputEntries.length
            ? `${inputEntries[0][0]} ${fmtInt(inputEntries[0][1])}`
            : '—';
        const widthPct = Math.max(3, Math.min(100, (rowsOut / maxRows) * 100));
        return `
          <button type="button" class="story-step${active ? ' is-active' : ''}" data-trace-step="${index}">
            <span class="story-step-index">${String(index + 1).padStart(2, '0')}</span>
            <span class="story-step-title">${esc(item.label || item.transformer)}</span>
            <span class="story-step-type">${esc(item.step_id)}</span>
            <span class="story-step-rows">${fmtInt(rowsOut)} <small>行</small></span>
            <span class="story-step-bar"><span style="width:${widthPct.toFixed(1)}%"></span></span>
            <span class="story-step-input">${esc(inputText)} →</span>
            <span class="story-step-delta ${deltaClass}">${deltaText}</span>
          </button>`;
      })
      .join('');

    return `
      <div class="story-trace-head">
        <div>
          <p class="story-muted">源表：${esc(sourceRows)}</p>
          <p class="story-muted">整个运行耗时（含逐步骤物化计数）：${fmtMs((story.run || {}).duration_ms)}</p>
        </div>
        <div class="story-timings">${timings}</div>
      </div>
      <div class="story-steps" aria-label="处理步骤">${cards}</div>
      ${renderStepDetail(step)}
      <p class="table-note">“转换构建”是组装 Spark 执行计划的耗时；“物化计数”是为统计行数并写入 Spark cache 触发计算的时间。逐步骤统计由 <code>collect_step_stats: true</code> 开启，会带来额外 count 开销，默认关闭。</p>
    `;
  }

  function renderStepDetail(step) {
    const changes = step.schema_changes || {};
    const inputRows = Object.entries(step.input_rows || {})
      .map(([name, count]) => `${name}: ${fmtInt(count)}`)
      .join('，');
    const dropped = step.dropped_rows;
    const schemaAdded = (changes.added || []).map((name) => `<code>${esc(name)}</code>`).join('') || '无';
    const schemaRemoved = (changes.removed || []).map((name) => `<code>${esc(name)}</code>`).join('') || '无';
    const typeChanged = (changes.type_changed || [])
      .map((item) => `<code>${esc(item.name)}</code>: ${esc(item.before)} → ${esc(item.after)}`)
      .join('；') || '无';
    const params = JSON.stringify(step.params || {}, null, 2);
    return `
      <div class="story-detail">
        <div class="story-detail-head">
          <div>
            <p class="eyebrow">步骤详情 · ${esc(step.step_id)}</p>
            <h3>${esc(step.label || step.transformer)} <code>${esc(step.transformer)}</code></h3>
          </div>
          <div class="story-detail-metrics">
            <span>输入 ${esc(inputRows || '—')}</span>
            <span>输出 <strong>${fmtInt(step.rows_out)}</strong> 行</span>
            ${dropped !== null && dropped !== undefined ? `<span>变化 <strong>${dropped > 0 ? '-' : ''}${fmtInt(Math.abs(dropped))}</strong> 行</span>` : ''}
            <span>构建 ${fmtMs(step.duration_ms)}</span>
            <span>物化 ${fmtMs(step.materialize_ms)}</span>
          </div>
        </div>
        ${step.description ? `<p class="story-muted">${esc(step.description)}</p>` : ''}
        <div class="story-detail-grid">
          <div>
            <h4>字段结构变化（相对主输入）</h4>
            <ul class="story-schema-diff">
              <li><span>新增</span><div>${schemaAdded}</div></li>
              <li><span>移除</span><div>${schemaRemoved}</div></li>
              <li><span>类型变化</span><div>${typeChanged}</div></li>
            </ul>
          </div>
          <div>
            <h4>步骤参数（来自 YAML）</h4>
            <pre class="story-json">${esc(params)}</pre>
          </div>
        </div>
      </div>
    `;
  }

  function renderQuality() {
    const quality = story.quality;
    if (!quality) return `<p class="story-empty">没有质量结果。</p>`;
    const rules = quality.rules || [];
    const passedCount = rules.filter((rule) => rule.passed).length;
    return `
      <div class="story-kpis">
        <div><strong>${fmtInt(quality.total_rows)}</strong><span>校验总行数</span></div>
        <div><strong>${fmtInt(quality.clean_rows)}</strong><span>通过行数</span></div>
        <div><strong>${fmtInt(quality.quarantined_rows)}</strong><span>隔离行数</span></div>
        <div><strong>${passedCount}/${rules.length}</strong><span>规则通过</span></div>
      </div>
      ${renderRuleTable(rules)}
      <p class="table-note">正常场景 4 条规则（3 error + 1 warn）全部通过，因此没有生成隔离区文件。${story.quality_failure ? '想验证拦截逻辑，可以查看 <button type="button" class="story-inline-link" data-story-tab="failure">异常数据演练</button>。' : ''}</p>
    `;
  }

  function renderRuleTable(rules) {
    if (!rules || !rules.length) return '<p class="story-empty">没有配置质量规则。</p>';
    const rows = rules
      .map((rule) => {
        const statusClass = rule.passed ? 'pass' : 'fail';
        const statusText = rule.passed ? '通过' : '失败';
        return `
          <tr>
            <td><code>${esc(rule.rule_id)}</code></td>
            <td>${esc(rule.type)}</td>
            <td><span class="story-badge ${rule.severity === 'error' ? 'error' : 'warn'}">${esc(rule.severity)}</span></td>
            <td><span class="story-badge ${statusClass}">${statusText}</span></td>
            <td>${fmtInt(rule.violation_count)}</td>
          </tr>`;
      })
      .join('');
    return `
      <div class="table-wrap story-table-wrap">
        <table class="data-table story-table">
          <thead><tr><th>规则 ID</th><th>类型</th><th>级别</th><th>结果</th><th>违规行数</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  function renderPerformance() {
    const benchmark = story.benchmark;
    if (!benchmark || !benchmark.groups) {
      return `<p class="story-empty">导出时未提供 benchmark.json，因此没有性能对照数据。</p>`;
    }
    const metricButtons = [
      ['runtime_ms', '中位耗时'],
      ['shuffle_read', 'Shuffle Read'],
      ['tasks', 'Tasks'],
    ]
      .map(([key, label]) => `<button type="button" class="story-subtab${perfMetric === key ? ' is-active' : ''}" data-perf-metric="${key}">${esc(label)}</button>`)
      .join('');
    const dataset = benchmark.dataset || {};
    const environment = benchmark.environment || {};
    const groups = Object.entries(benchmark.groups)
      .map(([groupName, group]) => renderBenchmarkGroup(groupName, group))
      .join('');
    return `
      <p class="story-muted">
        数据：${esc(dataset.name || 'benchmark')} · ${fmtInt(dataset.rows)} 行 · scale ${esc(dataset.scale_factor)}
        · Spark ${esc(environment.spark_version || '—')} · ${esc(environment.master || '—')} · ${esc(dataset.hot_merchant || '')}
      </p>
      <div class="story-subnav story-metric-nav">${metricButtons}</div>
      ${groups}
      <p class="table-note">每个实验 warm-up 后随机顺序跑 3 次取中位数；Shuffle / Tasks 来自 Spark UI REST API。给面试官讲结论时，可以切到「Shuffle Read」和「Tasks」看广播和加盐分别改变了什么。</p>
    `;
  }

  function renderBenchmarkGroup(groupName, group) {
    const experiments = group.experiments || [];
    if (!experiments.length) return '';
    const values = experiments.map((experiment) => benchmarkValue(experiment));
    const maxValue = Math.max(1, ...values.map((value) => Number(value) || 0));
    const title = groupName === 'join' ? 'Join 策略对比' : groupName === 'aggregate' ? '聚合倾斜对比' : groupName;
    const rows = experiments
      .map((experiment, index) => {
        const value = Number(values[index]) || 0;
        const widthPct = value > 0 ? Math.max(2, (value / maxValue) * 100) : 0;
        const speedup = Number(experiment.speedup_vs_baseline);
        return `
          <div class="story-bench-row">
            <div class="story-bench-label">
              <strong>${esc(experiment.label || experiment.name)}</strong>
              <span>${esc(experiment.description || '')}</span>
            </div>
            <div class="story-bench-bar">
              <div class="story-bar-track"><div class="story-bar-fill" style="width:${widthPct.toFixed(1)}%"></div></div>
              <span class="story-bench-value">${esc(benchmarkValueText(experiment))}${perfMetric === 'runtime_ms' && speedup > 0 ? ` · ${speedup.toFixed(2)}x` : ''}</span>
            </div>
          </div>`;
      })
      .join('');
    return `<section class="story-bench-group"><h4>${esc(title)}</h4>${rows}</section>`;
  }

  function benchmarkValue(experiment) {
    if (perfMetric === 'shuffle_read') return experiment.shuffle_read_bytes_median || 0;
    if (perfMetric === 'tasks') return experiment.tasks_median || 0;
    return experiment.runtime_ms_median || 0;
  }

  function benchmarkValueText(experiment) {
    if (perfMetric === 'shuffle_read') return fmtBytes(experiment.shuffle_read_bytes_median || 0);
    if (perfMetric === 'tasks') return `${fmtInt(experiment.tasks_median || 0)} tasks`;
    return fmtMs(experiment.runtime_ms_median || 0);
  }

  function renderFailure() {
    const failure = story.quality_failure;
    if (!failure) return `<p class="story-empty">本次导出没有包含异常数据演练。</p>`;
    const quality = failure.quality || {};
    const samples = failure.quarantine_samples || [];
    const sampleHeaders = samples.length ? Object.keys(samples[0]) : [];
    const sampleTable = samples.length
      ? `
        <div class="table-wrap story-table-wrap">
          <table class="data-table story-table story-samples">
            <thead><tr>${sampleHeaders.map((key) => `<th>${esc(key)}</th>`).join('')}</tr></thead>
            <tbody>${samples.map((row) => `<tr>${sampleHeaders.map((key) => `<td>${esc(valueText(row[key]))}</td>`).join('')}</tr>`).join('')}</tbody>
          </table>
        </div>`
      : '<p class="story-muted">没有捕获到隔离区样例。</p>';
    return `
      <div class="story-failure-banner">
        <div>
          <p class="eyebrow">质量拦截演练</p>
          <h3>${esc(failure.title || '异常数据演练')}</h3>
          <p>${esc(failure.description || '')}</p>
        </div>
        <div class="story-failure-status">
          <span class="story-badge ${failure.sink_blocked ? 'pass' : 'error'}">${failure.sink_blocked ? 'sink 已阻断' : 'sink 未阻断'}</span>
          <strong>${fmtInt(failure.quarantine_rows)}</strong>
          <span>行进入隔离区</span>
        </div>
      </div>
      <div class="story-kpis">
        <div><strong>${fmtInt(failure.injected_rows)}</strong><span>注入异常行</span></div>
        <div><strong>${fmtInt(failure.quarantine_rows)}</strong><span>隔离行数</span></div>
        <div><strong>${fmtInt(quality.total_rows)}</strong><span>校验总行数</span></div>
        <div><strong>${fmtInt(quality.clean_rows)}</strong><span>干净行数</span></div>
      </div>
      <p class="story-error-text">${esc(failure.error || '')}</p>
      ${renderRuleTable(quality.rules || [])}
      <details class="story-details" open>
        <summary>隔离区样例行（merchant_name 为 NULL）</summary>
        ${sampleTable}
      </details>
      <p class="table-note">这条链路使用同一份配置运行，只在源数据中加入 2 条未知商户交易。质量规则在 sink 之前阻断写入，隔离区文件保存问题行，正常数据不会被污染。</p>
    `;
  }

  root.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-story-tab]');
    if (tab) {
      setActiveTab(tab.dataset.storyTab);
      return;
    }
    const profileButton = event.target.closest('[data-profile-index]');
    if (profileButton) {
      profileIndex = Number(profileButton.dataset.profileIndex) || 0;
      renderPanel();
      return;
    }
    const stepButton = event.target.closest('[data-trace-step]');
    if (stepButton) {
      selectedStep = Number(stepButton.dataset.traceStep) || 0;
      renderPanel();
      return;
    }
    const metricButton = event.target.closest('[data-perf-metric]');
    if (metricButton) {
      perfMetric = metricButton.dataset.perfMetric || 'runtime_ms';
      renderPanel();
    }
  });

  fetch(dataUrl, { cache: 'no-cache' })
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    })
    .then((data) => {
      story = data;
      renderShell();
      renderPanel();
    })
    .catch((error) => {
      root.innerHTML = `<p class="story-error-text">数据快照加载失败（${esc(error.message)}）。请稍后刷新页面重试。</p>`;
    });
})();