(function () {
  'use strict';

  const STATE = {
    isPro: (typeof window !== "undefined" && !!window.LEADROUTE_EXIT_CONFIG && window.LEADROUTE_EXIT_CONFIG.offlinePro === true),
    proPriceUsd: 19,
    checkoutUrl: '',
    unlockPrefix: 'LROUTE-PRO-',
    filesLoaded: [],
    lastAudit: null
  };

  const SAMPLES = {
    weightedRouter: {
      name: 'enterprise-inbound-router.json',
      text: JSON.stringify({
        routers: [
          {
            id: 'rtr_ent_01',
            name: 'Enterprise Inbound Router (example.invalid)',
            owner: 'revops-lead@example.invalid',
            fallback_rep: 'fallback-ae@example.invalid',
            queues: [
              {
                name: 'NA Enterprise',
                assignment_mode: 'weighted_round_robin',
                rules: [{ order: 1, field: 'country', op: 'in', value: ['US', 'CA'] }, { order: 2, field: 'employees', op: '>=', value: 250 }],
                reps: [
                  { email: 'ae-north-1@example.invalid', weight: 3, capacity: 25 },
                  { email: 'ae-north-2@example.invalid', weight: 2, capacity: 15 }
                ]
              },
              {
                name: 'EMEA Mid-Market',
                assignment_mode: 'round_robin',
                rules: [{ order: 3, field: 'region', op: '==', value: 'EMEA' }],
                reps: [
                  { email: 'ae-emea-1@example.invalid', weight: 1, capacity: 20 }
                ]
              }
            ]
          }
        ]
      }, null, 2)
    },
    simpleTerritory: {
      name: 'smb-territory-router.json',
      text: JSON.stringify({
        routers: [
          {
            id: 'rtr_smb_02',
            name: 'SMB Region Router (example.invalid)',
            owner: 'growth-ops@example.invalid',
            fallback_rep: 'smb-triage@example.invalid',
            queues: [
              {
                name: 'West Coast SMB',
                assignment_mode: 'direct',
                rules: [{ order: 1, field: 'state', op: 'in', value: ['CA', 'WA', 'OR'] }],
                reps: [{ email: 'west-rep@example.invalid' }]
              },
              {
                name: 'East Coast SMB',
                assignment_mode: 'direct',
                rules: [{ order: 2, field: 'state', op: 'in', value: ['NY', 'MA', 'FL'] }],
                reps: [{ email: 'east-rep@example.invalid' }]
              }
            ]
          }
        ]
      }, null, 2)
    },
    multiTeammate: {
      name: 'partner-leads-router.json',
      text: JSON.stringify({
        routers: [
          {
            id: 'rtr_partner_03',
            name: 'Partner Referral Queue (example.invalid)',
            owner: 'teammate-alice@example.invalid',
            fallback_rep: 'partners-desk@example.invalid',
            queues: [
              {
                name: 'Agency Partners',
                assignment_mode: 'weighted_round_robin',
                rules: [{ order: 1, field: 'source', op: '==', value: 'partner' }],
                reps: [
                  { email: 'partner-mgr-1@example.invalid', weight: 2, capacity: 10 },
                  { email: 'partner-mgr-2@example.invalid', weight: 1, capacity: 10 }
                ]
              }
            ]
          }
        ]
      }, null, 2)
    }
  };

  function auditRouterFiles(files) {
    const routers = [];
    const queueRows = [];
    const owners = new Set();

    files.forEach((file) => {
      let parsed = null;
      try {
        parsed = JSON.parse(file.text || '{}');
      } catch (_err) {
        routers.push({
          file: file.name,
          name: 'Invalid JSON',
          owner: 'unknown',
          queuesCount: 0,
          repsCount: 0,
          usesWeighted: false,
          usesCapacity: false,
          hasFallback: false,
          recommendedPath: 'Fix JSON syntax from Zapier "Download my setup" ZIP'
        });
        return;
      }

      const list = Array.isArray(parsed.routers)
        ? parsed.routers
        : (Array.isArray(parsed) ? parsed : [parsed]);

      list.forEach((r, idx) => {
        if (!r || typeof r !== 'object') return;
        const name = r.name || r.id || ('Router #' + (idx + 1));
        const owner = r.owner || r.created_by || 'Verify creator (Download my setup only exports your own routers)';
        owners.add(owner);
        const queues = Array.isArray(r.queues) ? r.queues : [];
        const hasFallback = Boolean(r.fallback_rep || r.fallbackRep);
        let usesWeighted = false;
        let usesCapacity = false;
        let repsCount = 0;

        queues.forEach((q, qIdx) => {
          const mode = String(q.assignment_mode || q.mode || 'direct').toLowerCase();
          const reps = Array.isArray(q.reps) ? q.reps : [];
          repsCount += reps.length;
          const qWeighted = mode.includes('weighted') || reps.some((rep) => Number(rep.weight) > 1);
          const qCapacity = reps.some((rep) => rep.capacity !== undefined && rep.capacity !== null && Number(rep.capacity) > 0);
          if (qWeighted) usesWeighted = true;
          if (qCapacity) usesCapacity = true;

          queueRows.push({
            file: file.name,
            router: name,
            owner,
            queue: q.name || ('Queue #' + (qIdx + 1)),
            rulesCount: Array.isArray(q.rules) ? q.rules.length : 0,
            repsCount: reps.length,
            usesWeighted: qWeighted,
            usesCapacity: qCapacity,
            pathsCompatible: !(qWeighted || qCapacity),
            recommended: (qWeighted || qCapacity)
              ? 'Zapier MCP (JSON rebuild) or CRM Native — Zapier Paths does NOT support weighted round robin / rep capacity'
              : 'Zapier MCP, Zapier Paths, or CRM Native'
          });
        });

        const pathsCompatible = !(usesWeighted || usesCapacity);
        routers.push({
          file: file.name,
          name,
          owner,
          queuesCount: queues.length,
          repsCount,
          usesWeighted,
          usesCapacity,
          hasFallback,
          pathsCompatible,
          recommendedPath: pathsCompatible
            ? 'Zapier Paths, Official Zapier MCP, or CRM Native'
            : 'Official Zapier MCP (preserves weights/capacity/fallback) or CRM Native'
        });
      });
    });

    return { routers, queueRows, owners: Array.from(owners) };
  }

  function generateMcpSpec(audit) {
    if (!audit || !audit.routers.length) {
      return '# Load or paste a Lead Router JSON export first to generate your Zapier MCP rebuild brief.';
    }
    const lines = [
      '# Official Zapier MCP Rebuild Brief (Before Jan 15, 2027 Shutdown)',
      '# Zapier docs state rebuilding via Zapier MCP from your exported JSON preserves rule order, weighted round robin, rep capacity, and fallback rep.',
      ''
    ];
    audit.routers.forEach((r) => {
      lines.push('## Router: ' + r.name + ' (' + r.file + ')');
      lines.push('- Creator / Owner: ' + r.owner);
      lines.push('- Queues: ' + r.queuesCount + ' | Total Reps: ' + r.repsCount);
      lines.push('- Weighted Round Robin: ' + (r.usesWeighted ? 'YES (Requires Zapier MCP or CRM Native — not Zapier Paths)' : 'No'));
      lines.push('- Rep Capacity Caps: ' + (r.usesCapacity ? 'YES (Requires Zapier MCP or CRM Native — not Zapier Paths)' : 'No'));
      lines.push('- Fallback Rep Configured: ' + (r.hasFallback ? 'Yes' : 'Check fallback assignment'));
      lines.push('- Recommended Migration Path: ' + r.recommendedPath);
      lines.push('');
    });
    return lines.join('\n');
  }

  function generateIcs() {
    return [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//LeadRouteExit//Zapier Lead Router Shutdown//EN',
      'BEGIN:VEVENT',
      'UID:leadrouteexit-20270115-shutdown@leadrouteexit.local',
      'DTSTAMP:20261226T171500Z',
      'DTSTART;VALUE=DATE:20270115',
      'DTEND;VALUE=DATE:20270116',
      'SUMMARY:Zapier Lead Router Shutdown — Login Stops & Linked Zaps Turn Off',
      'DESCRIPTION:Zapier Lead Router shuts down Jan 15 2027 (login stops, Zaps using Lead Router turn off). Remember: Download my setup ZIP links expire in 7 days and only export routers YOU created (teammates must export theirs). Rebuild via official Zapier MCP, Zapier Paths (no weighted round robin/capacity), or CRM native rules.',
      'BEGIN:VALARM',
      'TRIGGER:-P10D',
      'ACTION:DISPLAY',
      'DESCRIPTION:10 days before Zapier Lead Router Jan 15 2027 shutdown',
      'END:VALARM',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:leadrouteexit-20270215-deletion@leadrouteexit.local',
      'DTSTAMP:20261226T171500Z',
      'DTSTART;VALUE=DATE:20270215',
      'DTEND;VALUE=DATE:20270216',
      'SUMMARY:Zapier Lead Router Permanent Data Deletion (Routers, Queues, Reps, Leads, Fields)',
      'DESCRIPTION:Zapier permanently deletes all Lead Router routers, queues, sales reps, leads, and fields on Feb 15 2027. Confirm all teammates archived their Download my setup ZIPs.',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n');
  }

  function escapeCsv(val) {
    const s = String(val == null ? '' : val);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function downloadBlob(filename, content, mime) {
    const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function el(id) { return document.getElementById(id); }

  function runAudit() {
    const pasted = el('pasteJson').value.trim();
    const files = STATE.filesLoaded.slice();
    if (pasted) {
      files.push({ name: 'pasted-router.json', text: pasted });
    }
    if (!files.length) {
      el('auditSummary').innerHTML = '<div class="alert warn">Load a synthetic sample or upload/paste a JSON file from Zapier "Download my setup" first.</div>';
      el('routerBody').innerHTML = '';
      el('queueBody').innerHTML = '';
      el('mcpSpecPreview').textContent = '';
      return;
    }

    const effectiveFiles = STATE.isPro ? files : files.slice(0, 1);
    const res = auditRouterFiles(effectiveFiles);
    STATE.lastAudit = res;

    const mcpRequired = res.routers.filter((r) => !r.pathsCompatible).length;
    let msg = 'Audited <strong>' + effectiveFiles.length + '</strong> local JSON file(s): <strong>' + res.routers.length + '</strong> router(s), <strong>' + res.queueRows.length + '</strong> queue(s). ' +
      (mcpRequired ? '<strong>' + mcpRequired + '</strong> router(s) use weighted round robin or rep capacity (requires official Zapier MCP or CRM native; not supported in Zapier Paths).' : 'All audited routers are compatible with Zapier Paths, Zapier MCP, or CRM native rules.');
    if (!STATE.isPro && files.length > 1) {
      msg += ' (Free mode audits 1 file at a time; unlock Pro to merge all teammates\' exports together.)';
    }
    el('auditSummary').innerHTML = '<div class="alert ' + (mcpRequired ? 'warn' : 'ok') + '">' + msg + '</div>';

    el('statRouters').textContent = String(res.routers.length);
    el('statQueues').textContent = String(res.queueRows.length);
    el('statMcpOnly').textContent = String(mcpRequired);
    el('statOwners').textContent = String(res.owners.length);

    const rBody = el('routerBody');
    rBody.innerHTML = '';
    res.routers.forEach((r) => {
      const tr = document.createElement('tr');
      tr.innerHTML =
        '<td><strong>' + r.name + '</strong><div class="small"><code>' + r.file + '</code> &bull; Owner: ' + r.owner + '</div></td>' +
        '<td>' + (r.usesWeighted ? '<span class="badge warn">Weighted RR</span> ' : '') + (r.usesCapacity ? '<span class="badge warn">Rep Capacity</span> ' : '') + (r.hasFallback ? '<span class="badge ok">Fallback Rep</span>' : '') + '</td>' +
        '<td>' + (r.pathsCompatible ? '<span class="badge ok">Paths / MCP / CRM</span>' : '<span class="badge danger">MCP or CRM Only</span>') + '<div class="small">' + r.recommendedPath + '</div></td>';
      rBody.appendChild(tr);
    });

    const qBody = el('queueBody');
    qBody.innerHTML = '';
    res.queueRows.forEach((q) => {
      const tr = document.createElement('tr');
      tr.innerHTML =
        '<td>' + q.router + '</td>' +
        '<td><strong>' + q.queue + '</strong></td>' +
        '<td>' + q.rulesCount + ' rule(s) / ' + q.repsCount + ' rep(s)</td>' +
        '<td>' + (q.pathsCompatible ? '<span class="badge ok">Yes</span>' : '<span class="badge danger">No (Weights/Cap)</span>') + '</td>' +
        '<td class="small">' + q.recommended + '</td>';
      qBody.appendChild(tr);
    });

    el('mcpSpecPreview').textContent = generateMcpSpec(res);
  }


  function initDom() {
    if (typeof document === 'undefined') return;

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        el(btn.dataset.tab).classList.add('active');
      });
    });

    el('fileInput').addEventListener('change', (ev) => {
      const list = Array.from(ev.target.files || []);
      STATE.filesLoaded = [];
      Promise.all(list.map((file) => file.text().then((text) => ({ name: file.name, text })))).then((loaded) => {
        STATE.filesLoaded = loaded;
        el('fileCountNote').textContent = loaded.length + ' local JSON file(s) staged (zero upload).';
        runAudit();
      });
    });

    el('btnAudit').addEventListener('click', runAudit);
    el('btnSampleWeighted').addEventListener('click', () => {
      STATE.filesLoaded = [];
      el('pasteJson').value = SAMPLES.weightedRouter.text;
      runAudit();
    });
    el('btnSampleSimple').addEventListener('click', () => {
      STATE.filesLoaded = [];
      el('pasteJson').value = SAMPLES.simpleTerritory.text;
      runAudit();
    });
    el('btnSampleMulti').addEventListener('click', () => {
      STATE.filesLoaded = [];
      el('pasteJson').value = SAMPLES.multiTeammate.text;
      runAudit();
    });

    el('btnExportCsv').addEventListener('click', () => {
      if (!STATE.lastAudit) runAudit();
      if (!STATE.lastAudit) return;
      const rows = STATE.isPro ? STATE.lastAudit.queueRows : STATE.lastAudit.queueRows.slice(0, 5);
      const header = ['file', 'router', 'owner', 'queue', 'rules_count', 'reps_count', 'weighted_rr', 'rep_capacity', 'paths_compatible', 'recommended_path'];
      const lines = [header.join(',')].concat(rows.map((r) => [r.file, r.router, r.owner, r.queue, r.rulesCount, r.repsCount, r.usesWeighted, r.usesCapacity, r.pathsCompatible, r.recommended].map(escapeCsv).join(',')));
      downloadBlob('leadrouteexit-queues.csv', lines.join('\n'), 'text/csv;charset=utf-8');
    });

    el('btnExportRunbook').addEventListener('click', () => {
      if (!STATE.isPro) {
        alert('Unlock LeadRouteExit Pro (offline package) to export the RevOps Migration Runbook Markdown.');
        return;
      }
      if (!STATE.lastAudit) runAudit();
      downloadBlob('leadrouteexit-migration-runbook.md', generateMcpSpec(STATE.lastAudit), 'text/markdown;charset=utf-8');
    });

    el('btnExportIcs').addEventListener('click', () => {
      if (!STATE.isPro) {
        alert('Unlock LeadRouteExit Pro (offline package) to export the Jan 15 / Feb 15 .ics calendar reminders.');
        return;
      }
      downloadBlob('zapier-lead-router-jan15-feb15-2027.ics', generateIcs(), 'text/calendar;charset=utf-8');
    });


  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { SAMPLES, auditRouterFiles, generateMcpSpec, generateIcs,  STATE };
  } else {
    window.addEventListener('DOMContentLoaded', initDom);
  }
})();

;(function () {
  function renderProPurchase() {
    var cfg = window.LEADROUTE_EXIT_CONFIG || {};
    var box = document.getElementById("pro-purchase");
    if (!box) return;
    var price = cfg.proPriceLabel || ("$" + (cfg.proPriceUsd || cfg.priceUsd));
    if (!/one[ -]?time/i.test(price)) price += " one-time";
    document.getElementById("pro-purchase-price").textContent = price;
    var target = document.getElementById("pro-checkout");
    target.textContent = "";
    var url = typeof cfg.checkoutUrl === "string" ? cfg.checkoutUrl.trim() : "";
    if (url && /^https:\/\//i.test(url)) {
      var link = document.createElement("a");
      link.id = "pro-get-link";
      link.className = "btn";
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Get Pro";
      target.appendChild(link);
    } else {
      target.textContent = "Coming soon on SellApp";
    }
    if (cfg.offlinePro === true) {
      target.textContent = "You are using the Pro offline package.";
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", renderProPurchase);
  else renderProPurchase();
})();
