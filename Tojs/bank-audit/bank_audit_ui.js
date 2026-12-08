(function (global) {
  "use strict";

  const state = {
    user: null,
    audits: [],
    activeAudit: null,
    parsed: null,
    settings: null,
    role: "",
    readOnly: false,
    students: [],
    diagnostics: null,
    parsedFile: null,
    activeCategory: null,
    purposeConfig: {},
    trace: null
  };

  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (v) => global.SomapBankAuditEngine.formatTsh(v);

  function db() {
    return global.firebase.database();
  }

  function year() {
    return global.SomapBankAuditStorage.year();
  }

  function school() {
    return global.SomapBankAuditStorage.school();
  }

  function toast(message, type) {
    if (global.Swal) Swal.fire(type === "error" ? "Bank Audit" : "Done", message, type || "success");
    else alert(message);
  }

  function setText(id, text) {
    const el = $(id);
    if (el) el.textContent = text;
  }

  function currentLogoPath() {
    return "../images/somap-logo.png.jpg";
  }

  async function fetchProfile(user) {
    const email = String(user?.email || "").toLowerCase();
    const keys = Array.from(new Set([email.replace(/\./g, "_"), email.replace(/[@.]/g, "_")])).filter(Boolean);
    for (const key of keys) {
      const snap = await db().ref(`users/${key}`).once("value");
      if (snap.exists()) return snap.val();
    }
    return {};
  }

  function normalizeRole(role) {
    return String(role || "").toLowerCase().replace(/[\s-]+/g, "_");
  }

  function allowedRole(role) {
    return ["admin", "administrator", "director", "accountant", "finance", "head_finance", "finance_manager", "bursar"].includes(normalizeRole(role));
  }

  function setStatus(text, type) {
    const el = $("parseStatus");
    if (!el) return;
    el.textContent = text;
    el.className = `rounded-lg px-3 py-2 text-sm ${type === "error" ? "bg-rose-50 text-rose-700" : type === "warn" ? "bg-amber-50 text-amber-700" : "bg-emerald-50 text-emerald-700"}`;
  }

  function setBusy(button, busy, text) {
    if (!button) return;
    if (busy) {
      button.dataset.originalText = button.textContent;
      button.disabled = true;
      button.textContent = text || "Working...";
    } else {
      button.disabled = false;
      button.textContent = button.dataset.originalText || button.textContent;
    }
  }

  function renderSummary(audit) {
    const t = audit?.totals || {};
    setText("sumDeposits", money(t.totalDeposits));
    setText("sumWithdrawals", money(t.totalWithdrawals));
    setText("sumNet", money(t.netMovement));
    setText("sumClosing", audit?.statement?.availableBalance == null ? 'Not reported' : money(audit.statement.availableBalance));
    setText('sumBook', audit?.statement?.bookBalance == null ? 'Not reported' : money(audit.statement.bookBalance));
    setText('sumUnallocated', money(audit?.categoryTotals?.['Unknown income']));
    setText('sumCharges', money(t.totalCharges));
    setText('sumBankCharges', money(t.bankCharges || 0));
    setText('sumRaw', String(t.transactionCount || 0));
    setText('sumEvents', String(t.groupedEventCount || 0));
    setText('sumWithdrawalEvents', String(t.withdrawalEventCount || 0));
    const info = $('statementInfo');
    if (info) info.innerHTML = Object.entries(audit?.statement || {}).map(([k,v]) => '<div><strong>' + esc(k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase())) + '</strong>: ' + esc(v == null ? 'Not reported' : typeof v === 'number' ? money(v) : v) + '</div>').join('');
    setText("sumRemedial", money(audit?.categoryTotals?.Remedial || 0));
    setText("sumTransport", money(audit?.categoryTotals?.["Transport / Usafiri"] || 0));
    setText("sumGraduation", money(audit?.categoryTotals?.Graduation || 0));
    setText("sumReview", String(t.reviewItems || 0));
    setText("activeAuditTitle", audit ? `${audit.bankName || "Bank"} - ${audit.uploadedFileName || "Statement"}` : "No audit selected");
    const sourceLabels = { pdf: "PDF statement", xls: "XLS statement", xlsx: "XLSX statement", csv: "CSV statement" };
    const sourceLabel = sourceLabels[audit?.sourceType] || "Statement";
    setText("activeAuditMeta", audit ? `Source: ${sourceLabel} | File: ${audit.uploadedFileName || "Not reported"} | ${audit.statementPeriodFrom || "Period not set"} to ${audit.statementPeriodTo || "not set"} | ${audit.transactions?.length || 0} transactions` : "Upload or open a saved audit.");
  }

  function rowHtml(t) {
    return `<tr>
      <td>${esc(t.dateLabel || t.date || "")}<br>${esc(t.postingTime || "")}</td>
      <td>${esc(t.category || "")}</td>
      <td>${esc(t.detectedStudentName || t.counterpartyName || "")}<br>${esc(t.extractedClass || "")}<br>Sender: ${esc(t.sender || "Not stated")}</td>
      <td class="num">${t.moneyIn ? money(t.moneyIn) : ""}</td>
      <td class="num">${t.moneyOut ? money(t.moneyOut) : ""}</td>
      <td>${esc(t.description || "")}<br><strong>Bank REF:</strong> ${esc(t.bankReference || t.reference)}<br><strong>AB:</strong> ${esc(t.paymentReference || "Not stated")}<br>Written purpose: ${esc(t.writtenPurpose || "Not stated")}<br>Book balance: ${money(t.balance)}</td>
      <td>${esc((t.reviewFlags || []).join("; "))}<br>Match: ${esc(t.studentMatch?.name || "Not confirmed")}<br>Confidence: ${esc(t.studentMatch?.confidence ?? "Not assessed")}<br>Allocation: ${esc(t.allocationStatus || "Unallocated")}${t.moneyIn > 0 && !state.readOnly ? `<br><button type="button" data-allocate="${esc(t.id)}">Match / split allocation</button>` : ""}</td>
    </tr>`;
  }

  function renderTable(id, rows, empty) {
    const el = $(id);
    if (!el) return;
    el.innerHTML = rows?.length ? rows.map(rowHtml).join("") : `<tr><td colspan="7" class="empty">${esc(empty || "No records.")}</td></tr>`;
  }

  function renderWithdrawalEvents(audit) {
    const el = $("withdrawalBody");
    if (!el) return;
    const rows = audit?.withdrawalEvents || [];
    el.innerHTML = rows.length ? rows.map((w) => `<tr>
      <td>${esc(w.dateLabel || w.date || "")}</td>
      <td>${esc(w.dayOfWeek || "")}<br>${esc(w.postingTime || "")}</td>
      <td>${esc(w.recipient || "Not stated")}<br>${esc(w.recipientAccount || "")}<br>${esc(w.bankReference || w.reference)}</td>
      <td class="num">${money(w.amountWithdrawn)}</td>
      <td class="num">${money(w.charges)}</td>
      <td class="num">${money(w.totalImpact)}</td>
      <td>${esc(w.description || "")}<details><summary>View raw bank lines</summary>${(w.rawLines || []).map(t => `<p>${esc(t.postingTime)} | ${money(t.moneyOut)} | Balance ${money(t.balance)}<br>${esc(t.rawNarration)}</p>`).join("")}</details></td>
      <td>${esc(w.businessPurpose || "Purpose not stated in bank narration")}<br>Supporting evidence: ${esc(w.evidence || "Required")}<br>Reviewer: ${esc(w.reviewer || "Not assigned")}<br>${esc(w.reviewStatus || "Pending documentation")}<br>${esc((w.reviewFlags || []).join("; "))}</td>
    </tr>`).join("") : `<tr><td colspan="8" class="empty">No withdrawal events.</td></tr>`;
  }

  // ---- Withdrawal trace: pick a recipient, confirm linked names / numbers, optionally add other
  // recipients, optionally compare with the transport expense book, then download the trace PDF.
  // Read-only analysis: nothing here writes to the database.
  function traceState(audit) {
    if (!state.trace || state.trace.audit !== audit) {
      state.trace = { audit, subject: "", linked: {}, addOthers: false, others: new Set(), filter: "", compare: false, transport: null, loading: false, error: "" };
    }
    return state.trace;
  }

  function traceSubjectKeys(tr) {
    return tr.subject ? [tr.subject, ...Object.keys(tr.linked).filter((k) => tr.linked[k])] : [];
  }

  function traceResult(audit, tr) {
    return global.SomapBankAuditTrace.build(audit, {
      subjectKeys: traceSubjectKeys(tr), otherKeys: tr.addOthers ? [...tr.others] : [],
      transport: tr.compare && tr.transport ? tr.transport : null
    });
  }

  function chooseTraceSubject(key) {
    const tr = state.trace;
    if (!tr) return;
    tr.subject = key; tr.linked = {}; tr.others.delete(key);
    const list = global.SomapBankAuditTrace.recipients(tr.audit);
    global.SomapBankAuditTrace.related(list, key).forEach((r) => { tr.linked[r.key] = r.strong; });
    renderTrace(tr.audit);
    $("tracePanel")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function loadTraceTransport(tr) {
    const { from, to } = traceResult(tr.audit, tr);
    tr.loading = true; tr.error = ""; renderTrace(tr.audit);
    try {
      tr.transport = await global.SomapBankAuditStorage.listTransportExpenses(from, to);
      if (tr.transport.warnings.length) tr.error = `Some expense records could not be read: ${tr.transport.warnings.join("; ")}`;
    } catch (error) {
      console.error(error);
      tr.error = `Transport expenses could not be loaded: ${error.message || error}`;
      tr.compare = false;
    } finally {
      tr.loading = false;
      if (state.trace === tr) renderTrace(tr.audit);
    }
  }

  function renderTrace(audit) {
    const statsEl = $("traceStats"), panel = $("tracePanel");
    if (!statsEl || !panel || !global.SomapBankAuditTrace) return;
    const T = global.SomapBankAuditTrace, list = T.recipients(audit).filter((r) => r.count);
    if (!audit || !list.length) { statsEl.innerHTML = ""; panel.hidden = true; return; }
    const tr = traceState(audit);
    const allSent = list.reduce((n, r) => n + r.principal, 0);
    const share = (v) => `${allSent ? ((v / allSent) * 100).toFixed(1) : "0.0"}%`;
    statsEl.innerHTML = `<div class="metric hero"><span>Sent to people</span><strong>${money(allSent)}</strong><small>${list.reduce((n, r) => n + r.count, 0)} transfers to ${list.length} recipient${list.length === 1 ? "" : "s"}</small></div>`
      + list.slice(0, 3).map((r, i) => `<button type="button" class="metric metric-link${tr.subject === r.key ? " active" : ""}" data-trace-pick="${esc(r.key)}">
        <span>#${i + 1} received</span><strong>${esc(r.name)}</strong><small>${money(r.principal)} | ${share(r.principal)} | ${r.count} transfer${r.count === 1 ? "" : "s"}${r.phones.length ? " | " + esc(r.phones.join(", ")) : ""}</small><small>Click to trace</small></button>`).join("");
    statsEl.querySelectorAll("[data-trace-pick]").forEach((b) => b.addEventListener("click", () => chooseTraceSubject(b.dataset.tracePick)));

    panel.hidden = false;
    const period = `${audit.statementPeriodFrom || "start"} to ${audit.statementPeriodTo || "end"}`;
    let html = `<h3>Trace who received the money</h3>
      <p>Choose a recipient to see everything sent to them, through every phone number and account, and compare it with the transport expense book for ${esc(period)}.</p>
      <div class="trace-step"><strong>1. Whose withdrawals do you want to see?</strong>
        <select id="traceSubject"><option value="">Choose a recipient...</option>${list.map((r) =>
          `<option value="${esc(r.key)}"${r.key === tr.subject ? " selected" : ""}>${esc(r.name)} - ${esc(money(r.principal))} (${r.count} transfer${r.count === 1 ? "" : "s"})${r.phones.length ? " - " + esc(r.phones.join(", ")) : ""}</option>`).join("")}</select></div>`;
    if (tr.subject) {
      const related = T.related(T.recipients(audit), tr.subject);
      const r = traceResult(audit, tr), S = r.subject;
      html += `<div class="trace-step"><strong>2. Names and numbers counted as the same person</strong>
        ${related.length ? `<p class="text-slate-500 text-sm" style="margin:0 0 6px">Ticked = SoMAp thinks it is the same person. Untick anyone who is not; tick dashed ones that are.</p>
        <div class="trace-list">${related.map((x) => { const rec = list.find((l) => l.key === x.key) || T.recipients(audit).find((l) => l.key === x.key);
          return `<label class="${x.strong ? "" : "weak"}"><input type="checkbox" data-trace-link="${esc(x.key)}"${tr.linked[x.key] ? " checked" : ""}><span>${esc(rec?.name || x.key)}<small>${esc(money(rec?.principal || 0))} | ${esc(x.reason)}</small></span></label>`; }).join("")}</div>`
          : `<p class="text-slate-500 text-sm" style="margin:0">No other names or numbers look like this person.</p>`}
        <div class="trace-figures">
          <div class="bad"><span>Received in total</span><strong>${money(S.principal)}</strong><small>${S.count} transfers, plus ${money(S.charges)} charges</small></div>
          ${S.channels.map((c) => `<div><span>${esc(c.label)}</span><strong>${money(c.principal)}</strong><small>${esc(c.account || "")} ${c.count} transfer${c.count === 1 ? "" : "s"}</small></div>`).join("")}
          ${S.paidBackTotal ? `<div class="good"><span>Paid back into the account</span><strong>${money(S.paidBackTotal)}</strong><small>${S.paidBack.length} deposit${S.paidBack.length === 1 ? "" : "s"}</small></div>` : ""}
          ${S.weekend.length ? `<div><span>Weekend transfers</span><strong>${S.weekend.length}</strong><small>${money(S.weekend.reduce((n, w) => n + w.amountWithdrawn, 0))}</small></div>` : ""}
        </div>
        ${S.viaNumber.length ? `<div class="trace-note">${S.viaNumber.length} transfer(s) went to this person's number under another name: ${esc([...new Set(S.viaNumber.map((w) => w.recipient))].join(", "))}. Tick that name above to include it.</div>` : ""}
      </div>
      <div class="trace-step"><strong>3. What about other withdrawals?</strong>
        <div class="trace-choices"><button type="button" data-trace-others="no" class="${tr.addOthers ? "" : "on"}">Only this person</button><button type="button" data-trace-others="yes" class="${tr.addOthers ? "on" : ""}">Yes, add other recipients</button></div>
        ${tr.addOthers ? `<p class="text-slate-500 text-sm" style="margin:8px 0 6px">Tick everyone to add (e.g. drivers paid from the same budget). Leave unticked anyone to omit, such as agreed payments.</p>
          <input type="search" id="traceFilter" placeholder="Filter names or numbers" value="${esc(tr.filter)}">
          <div class="trace-choices" style="margin-top:6px"><button type="button" id="traceAllShown">Tick all shown</button><button type="button" id="traceNone">Clear</button></div>
          <div id="traceOthersList" class="trace-list"></div>` : ""}
      </div>
      <div class="trace-step"><strong>4. Compare with transport expenses for ${esc(period)}?</strong>
        <div class="trace-choices"><button type="button" data-trace-compare="yes" class="${tr.compare ? "on" : ""}">Yes, compare</button><button type="button" data-trace-compare="no" class="${tr.compare ? "" : "on"}">No</button></div>
        ${tr.loading ? `<p class="text-slate-500 text-sm" style="margin-top:8px">Loading transport expenses...</p>` : ""}
        ${tr.error ? `<div class="trace-note">${esc(tr.error)}</div>` : ""}
        ${tr.compare && r.transport ? traceComparisonHtml(r) : ""}
      </div>
      <div class="trace-step"><div class="trace-choices"><button type="button" id="traceDownload" class="on"${tr.loading ? " disabled" : ""}>Download trace report (PDF)</button></div></div>`;
    }
    panel.innerHTML = html;
    $("traceSubject")?.addEventListener("change", (e) => {
      if (e.target.value) chooseTraceSubject(e.target.value);
      else { tr.subject = ""; tr.linked = {}; renderTrace(audit); }
    });
    panel.querySelectorAll("[data-trace-link]").forEach((cb) => cb.addEventListener("change", () => {
      tr.linked[cb.dataset.traceLink] = cb.checked;
      if (cb.checked) tr.others.delete(cb.dataset.traceLink);
      renderTrace(audit);
    }));
    panel.querySelectorAll("[data-trace-others]").forEach((b) => b.addEventListener("click", () => { tr.addOthers = b.dataset.traceOthers === "yes"; renderTrace(audit); }));
    panel.querySelectorAll("[data-trace-compare]").forEach((b) => b.addEventListener("click", () => {
      tr.compare = b.dataset.traceCompare === "yes";
      if (tr.compare && !tr.transport && !tr.loading) loadTraceTransport(tr);
      else renderTrace(audit);
    }));
    $("traceDownload")?.addEventListener("click", () => downloadTracePdf(audit, tr));
    if (tr.addOthers) renderTraceOthers(audit, tr, list);
  }

  // Only the list re-renders while typing in the filter, so the search box keeps focus.
  function renderTraceOthers(audit, tr, list) {
    const el = $("traceOthersList");
    if (!el) return;
    const taken = new Set(traceSubjectKeys(tr));
    const q = tr.filter.toLowerCase().trim();
    const shown = list.filter((r) => !taken.has(r.key) && (!q || `${r.name} ${r.phones.join(" ")}`.toLowerCase().includes(q)));
    el.innerHTML = shown.length ? shown.map((r) => `<label><input type="checkbox" data-trace-other="${esc(r.key)}"${tr.others.has(r.key) ? " checked" : ""}><span>${esc(r.name)}<small>${esc(money(r.principal))} | ${r.count} transfer${r.count === 1 ? "" : "s"}${r.phones.length ? " | " + esc(r.phones.join(", ")) : ""} | ${esc(r.channels.join(", "))}</small></span></label>`).join("")
      : `<p class="text-slate-500 text-sm">No other recipients${q ? " match" : ""}.</p>`;
    el.querySelectorAll("[data-trace-other]").forEach((cb) => cb.addEventListener("change", () => {
      if (cb.checked) tr.others.add(cb.dataset.traceOther); else tr.others.delete(cb.dataset.traceOther);
      renderTrace(audit);
    }));
    const filter = $("traceFilter");
    if (filter && !filter.dataset.bound) {
      filter.dataset.bound = "1";
      filter.addEventListener("input", () => { tr.filter = filter.value; renderTraceOthers(audit, tr, list); });
    }
    $("traceAllShown")?.addEventListener("click", () => { shown.forEach((r) => tr.others.add(r.key)); renderTrace(audit); }, { once: true });
    $("traceNone")?.addEventListener("click", () => { tr.others.clear(); renderTrace(audit); }, { once: true });
  }

  function traceComparisonHtml(r) {
    const T = r.transport, bad = r.unexplained > 0;
    const coverage = !T.rows.length ? "No transport expenses are written for this period yet."
      : T.tail ? `Expenses are written up to ${T.lastDate}. Nothing written from ${T.tail.from} to ${T.tail.to} (${T.tail.days} day${T.tail.days === 1 ? "" : "s"}).`
      : `Expenses are written for the whole period, up to ${T.lastDate}.`;
    return `<div class="trace-figures">
        <div><span>Withdrawn${r.others.length ? " (incl. others)" : ""}</span><strong>${money(r.includedPrincipal)}</strong><small>${r.included.length} transfers</small></div>
        <div class="good"><span>- Transport expenses written</span><strong>${money(T.total)}</strong><small>${T.rows.length} entries</small></div>
        <div class="good"><span>- Paid back to the bank</span><strong>${money(r.subject.paidBackTotal)}</strong><small>${r.subject.paidBack.length} deposit${r.subject.paidBack.length === 1 ? "" : "s"}</small></div>
        <div class="${bad ? "bad" : "good"}"><span>${bad ? "= Unexplained" : "= Fully explained"}</span><strong>${money(Math.abs(r.unexplained))}</strong><small>${bad ? "Ask where this money is" : "Expenses + paid back exceed withdrawals"}</small></div>
        ${T.pendingTotal ? `<div><span>Awaiting approval</span><strong>${money(T.pendingTotal)}</strong><small>Not counted</small></div>` : ""}
      </div>
      <div class="trace-note">${esc(coverage)}${T.gaps.length ? ` ${T.gaps.length} stretch(es) of 3+ weekdays have no expense written.` : ""}${T.backdatedTotal ? ` ${esc(money(T.backdatedTotal))} entered for days before the period is left out.` : ""}</div>`;
  }

  async function downloadTracePdf(audit, tr) {
    if (!tr.subject) return toast("Choose a recipient first.", "error");
    if (!global.SomapBankAuditTracePdf) return toast("Trace report module not loaded. Refresh and try again.", "error");
    try {
      await global.SomapBankAuditTracePdf.download(audit, traceResult(audit, tr));
    } catch (error) {
      console.error(error);
      toast(error.message || "Could not create the trace report.", "error");
    }
  }

  function renderFindings(audit) {
    const el = $("findingsList");
    if (!el) return;
    el.innerHTML = (audit?.findings || []).length
      ? audit.findings.map((f) => `<li>${esc(f)}</li>`).join("")
      : "<li>No findings yet.</li>";
  }

  function renderCategoryTotals(audit) {
    const el = $("categoryTotals");
    if (!el) return;
    const rows = Object.entries(audit?.categoryTotals || {});
    el.innerHTML = rows.length
      ? rows.map(([name, total]) => `<div class="${name === state.activeCategory ? "active-category" : ""}" data-category="${esc(name)}"><span>${esc(name)}</span><strong>${money(total)}</strong></div>`).join("")
      : "<p>No category totals yet.</p>";
    el.querySelectorAll("[data-category]").forEach((card) => card.addEventListener("click", () => toggleCategoryDetail(card.dataset.category)));
    renderCategoryDetail(audit);
  }

  // ---- Payment-purpose decisions (per school, see SomapBankAuditStorage.getPurposeConfig) ----
  const RESERVED_PURPOSES = ["unknown income", "transfer reversal", "transfer in", "transfer out", "bank charge", "unknown expense", "unclassified transaction"];

  function purposeCategoryNames() {
    return global.SomapCrdb.purposeNames(state.purposeConfig);
  }

  function purposeAliases() {
    return Object.entries(state.purposeConfig?.aliases || {}).map(([key, v]) => ({
      key, category: typeof v === "string" ? v : v?.category, label: (v && typeof v === "object" && v.label) || key
    }));
  }

  function aliasPatch(keys, category, label) {
    const stamp = { updatedAt: Date.now(), updatedBy: state.user?.email || "" };
    return Object.fromEntries(keys.map((k) => [`aliases/${k}`, { category, label, ...stamp }]));
  }

  function titleCase(value) {
    return String(value || "").replace(/\s+/g, " ").trim().toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  }

  async function askPurposeName(title, value) {
    let name = global.Swal
      ? (await Swal.fire({ title, input: "text", inputValue: value, showCancelButton: true, confirmButtonText: "Save",
          inputValidator: (v) => !String(v || "").trim() && "Enter a name." })).value
      : global.prompt(title, value);
    name = String(name || "").replace(/\s+/g, " ").trim().slice(0, 60);
    if (!name) return "";
    if (RESERVED_PURPOSES.includes(name.toLowerCase())) { toast(`"${name}" is a system category. Choose another name.`, "error"); return ""; }
    return name;
  }

  async function savePurposeDecision(patch, message) {
    if (state.readOnly) return;
    try {
      state.purposeConfig = await global.SomapBankAuditStorage.updatePurposeConfig(patch);
      if (state.activeAudit) renderAudit(state.activeAudit);
      else renderCustomMetrics(null);
      renderPurposeSettings();
      if (message) setStatus(message, "ok");
    } catch (error) {
      console.error(error);
      toast(`Could not save payment type: ${error.message || error}`, "error");
    }
  }

  async function acceptPurpose(s) {
    const name = await askPurposeName(`Add "${s.label}" as a payment type`, titleCase(s.label));
    if (!name) return;
    const existing = purposeCategoryNames().find((n) => n.toLowerCase() === name.toLowerCase());
    if (existing) return mergePurpose(s, existing);
    const id = global.SomapBankAuditStorage.newPurposeCategoryId();
    await savePurposeDecision({
      [`categories/${id}`]: { name, createdAt: Date.now(), createdBy: state.user?.email || "" },
      ...aliasPatch(s.keys, name, s.label)
    }, `"${name}" added as a payment type. ${s.count} payment(s) moved out of Unknown income.`);
  }

  function mergePurpose(s, target) {
    return savePurposeDecision(aliasPatch(s.keys, target, s.label), `"${s.label}" will now be counted as ${target}.`);
  }

  function rejectPurpose(s) {
    const stamp = { label: s.label, rejectedAt: Date.now(), rejectedBy: state.user?.email || "" };
    return savePurposeDecision(Object.fromEntries(s.keys.map((k) => [`rejectedLabels/${k}`, stamp])),
      `"${s.label}" stays in Unknown income and will not be suggested again. Restore it in Settings if needed.`);
  }

  // Two kinds of card: a clear new name ("Pre form one") is offered as its own payment type
  // (Yes / No); a slip of the pen ("Gradu", "Usafr") is offered as a merge into the one existing
  // type it resembles. Clear names are never offered as merges.
  function renderPurposeSuggestions(audit) {
    const el = $("purposeSuggestions");
    if (!el) return;
    const list = state.readOnly ? [] : (audit?.purposeSuggestions || []);
    const who = (s) => `${s.count} payment${s.count === 1 ? "" : "s"}, ${money(s.total)}, from: ${esc(s.names.join(", ") || "names not stated")}${s.variants.length > 1 ? `<br>Spellings seen: ${esc(s.variants.join(", "))}` : ""}`;
    el.innerHTML = list.map((s, i) => s.mergeInto ? `<div class="purpose-card merge" data-suggestion="${i}">
      <h3>"${esc(s.label)}" looks like a misspelling of ${esc(s.mergeInto)}</h3>
      <p>${who(s)}</p>
      <div class="actions">
        <strong>Count these as ${esc(s.mergeInto)}?</strong>
        <button type="button" data-purpose-merge>Yes, it is ${esc(s.mergeInto)}</button>
        <button type="button" class="ghost" data-purpose-yes>No, it is a new payment type</button>
        <button type="button" class="danger" data-purpose-no>Leave as unknown</button>
      </div>
    </div>` : `<div class="purpose-card" data-suggestion="${i}">
      <h3>New payment type found: "${esc(s.label)}"</h3>
      <p>${who(s)}</p>
      <div class="actions">
        <strong>Add "${esc(titleCase(s.label))}" as a payment type, like Transport or Graduation?</strong>
        <button type="button" data-purpose-yes>Yes, add it</button>
        <button type="button" class="danger" data-purpose-no>No</button>
      </div>
    </div>`).join("");
    el.querySelectorAll("[data-suggestion]").forEach((card) => {
      const s = list[Number(card.dataset.suggestion)];
      card.querySelector("[data-purpose-yes]").addEventListener("click", () => acceptPurpose(s));
      card.querySelector("[data-purpose-no]").addEventListener("click", () => rejectPurpose(s));
      card.querySelector("[data-purpose-merge]")?.addEventListener("click", () => mergePurpose(s, s.mergeInto));
    });
  }

  // Dashboard tile per approved payment type, plus a tile to add one before any statement uses it.
  function renderCustomMetrics(audit) {
    const el = $("customMetrics");
    if (!el) return;
    const builtin = global.SomapCrdb.BUILTIN_PURPOSE_NAMES;
    const names = purposeCategoryNames().filter((n) => !builtin.includes(n));
    const income = (audit?.transactions || []).filter((t) => t.moneyIn > 0);
    el.innerHTML = names.map((name) => {
      const rows = income.filter((t) => t.category === name);
      return `<button type="button" class="metric metric-link" data-metric-category="${esc(name)}"><span>${esc(name)} collected:</span><strong>${money(rows.reduce((n, t) => n + t.moneyIn, 0))}</strong><small>${rows.length} payment${rows.length === 1 ? "" : "s"}</small></button>`;
    }).join("") + (state.readOnly ? "" : `<button type="button" class="metric metric-add" id="addPurposeMetric"><span>New payment type</span><strong>+ Add</strong><small>e.g. Books, Uniform</small></button>`);
    el.querySelectorAll("[data-metric-category]").forEach((btn) => btn.addEventListener("click", () => {
      document.querySelector('[data-tab="summary"]')?.click();
      state.activeCategory = btn.dataset.metricCategory;
      renderCategoryTotals(state.activeAudit);
      $("categoryDetail")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }));
    $("addPurposeMetric")?.addEventListener("click", addPurposeManually);
  }

  async function addPurposeManually() {
    let name = "", spellings = "";
    if (global.Swal) {
      const r = await Swal.fire({
        title: "Add a payment type",
        html: '<p style="font-size:.9rem;color:#475569">Use this when parents start paying something new into the bank (for example Books or Uniform). Future statements will count payments with this name automatically.</p>'
          + '<input id="newPurposeName" class="swal2-input" placeholder="Name, e.g. Books">'
          + '<input id="newPurposeSpellings" class="swal2-input" placeholder="Other spellings, comma separated (optional)">',
        showCancelButton: true, confirmButtonText: "Add",
        preConfirm: () => {
          const n = document.getElementById("newPurposeName").value;
          if (!n.trim()) { Swal.showValidationMessage("Enter a name."); return false; }
          return { n, s: document.getElementById("newPurposeSpellings").value };
        }
      });
      if (!r.isConfirmed) return;
      name = r.value.n; spellings = r.value.s;
    } else {
      name = global.prompt("Name of the new payment type (e.g. Books)") || "";
    }
    name = String(name).replace(/\s+/g, " ").trim().slice(0, 60);
    if (!name) return;
    if (RESERVED_PURPOSES.includes(name.toLowerCase())) return toast(`"${name}" is a system category. Choose another name.`, "error");
    if (purposeCategoryNames().some((n) => n.toLowerCase() === name.toLowerCase())) return toast(`"${name}" already exists.`, "error");
    const keys = [name, ...String(spellings).split(",")].map((l) => [global.SomapCrdb.purposeKey(l), l.trim()]).filter(([k]) => k);
    const id = global.SomapBankAuditStorage.newPurposeCategoryId();
    const patch = { [`categories/${id}`]: { name, createdAt: Date.now(), createdBy: state.user?.email || "" } };
    keys.forEach(([k, label]) => { Object.assign(patch, aliasPatch([k], name, label)); patch[`rejectedLabels/${k}`] = null; });
    await savePurposeDecision(patch, `"${name}" added. It now has its own dashboard card.`);
  }

  function renderPurposeSettings() {
    const el = $("purposeSettings");
    if (!el) return;
    const cfg = state.purposeConfig || {};
    const aliases = purposeAliases();
    const names = purposeCategoryNames();
    const custom = Object.entries(cfg.categories || {}).filter(([, c]) => c?.name);
    const chips = (name) => aliases.filter((a) => a.category === name).map((a) =>
      `<span class="alias-chip">${esc(a.label)}${state.readOnly ? "" : `<button type="button" title="Remove this spelling" data-alias-remove="${esc(a.key)}">×</button>`}</span>`).join("")
      || '<span class="text-slate-500 text-sm">No extra spellings yet.</span>';
    const builtin = global.SomapCrdb.BUILTIN_PURPOSE_NAMES.map((name) =>
      `<div class="purpose-type"><h3>${esc(name)} <small class="text-slate-500">(built-in)</small></h3><div>${chips(name)}</div></div>`);
    const customHtml = custom.map(([id, c]) => `<div class="purpose-type" data-category-id="${esc(id)}">
      <h3>${esc(c.name)}</h3><div>${chips(c.name)}</div>
      ${state.readOnly ? "" : `<div class="actions">
        <button type="button" class="ghost" data-category-rename>Rename</button>
        <select data-category-target aria-label="Merge into"><option value="">Merge into…</option>${names.filter((n) => n !== c.name).map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("")}</select>
        <button type="button" class="ghost" data-category-merge>Merge</button>
        <button type="button" class="danger" data-category-delete>Delete</button>
      </div>`}
    </div>`);
    const rejected = Object.entries(cfg.rejectedLabels || {}).map(([key, r]) =>
      `<span class="alias-chip">${esc(r?.label || key)}${state.readOnly ? "" : `<button type="button" title="Suggest this label again" data-rejected-restore="${esc(key)}">↺</button>`}</span>`).join("");
    const minCount = Math.max(1, Number(cfg.minCount) || 2);
    const controls = state.readOnly ? "" : `<div class="purpose-type"><div class="actions">
        <label for="purposeMinCount">Suggest a new payment type when at least</label>
        <input id="purposeMinCount" type="number" min="1" max="50" value="${minCount}" style="width:70px">
        <span>payments use the same name.</span>
        <button type="button" class="ghost" id="savePurposeMinCount">Save</button>
        <button type="button" id="addPurposeSettings">+ Add payment type</button>
      </div></div>`;
    el.innerHTML = controls + [...builtin, ...customHtml].join("")
      + `<div class="purpose-type"><h3>Not payment types (kept in Unknown income)</h3><div>${rejected || '<span class="text-slate-500 text-sm">None.</span>'}</div></div>`;

    $("addPurposeSettings")?.addEventListener("click", addPurposeManually);
    $("savePurposeMinCount")?.addEventListener("click", () => {
      const n = Math.round(Number($("purposeMinCount").value));
      if (!(n >= 1 && n <= 50)) return toast("Enter a number from 1 to 50.", "error");
      savePurposeDecision({ minCount: n }, `New payment types will be suggested once ${n} payment(s) use the same name.`);
    });
    el.querySelectorAll("[data-alias-remove]").forEach((btn) => btn.addEventListener("click", () =>
      savePurposeDecision({ [`aliases/${btn.dataset.aliasRemove}`]: null }, "Spelling removed.")));
    el.querySelectorAll("[data-rejected-restore]").forEach((btn) => btn.addEventListener("click", () =>
      savePurposeDecision({ [`rejectedLabels/${btn.dataset.rejectedRestore}`]: null }, "Label will be suggested again on the next statement that uses it.")));
    el.querySelectorAll("[data-category-id]").forEach((card) => {
      const id = card.dataset.categoryId, old = cfg.categories[id].name;
      const moveAliases = (target) => Object.fromEntries(aliases.filter((a) => a.category === old)
        .map((a) => [`aliases/${a.key}`, target ? { category: target, label: a.label, updatedAt: Date.now(), updatedBy: state.user?.email || "" } : null]));
      card.querySelector("[data-category-rename]")?.addEventListener("click", async () => {
        const name = await askPurposeName(`Rename "${old}"`, old);
        if (!name || name === old) return;
        if (names.some((n) => n.toLowerCase() === name.toLowerCase())) return toast(`"${name}" already exists. Use Merge instead.`, "error");
        savePurposeDecision({ [`categories/${id}/name`]: name, ...moveAliases(name) }, `Renamed "${old}" to "${name}".`);
      });
      card.querySelector("[data-category-merge]")?.addEventListener("click", () => {
        const target = card.querySelector("[data-category-target]").value;
        if (!target) return toast("Choose the payment type to merge into.", "error");
        savePurposeDecision({ [`categories/${id}`]: null, ...moveAliases(target) }, `"${old}" merged into ${target}.`);
      });
      card.querySelector("[data-category-delete]")?.addEventListener("click", () => {
        if (!global.confirm(`Delete payment type "${old}"? Its payments return to Unknown income and its labels will be suggested again.`)) return;
        savePurposeDecision({ [`categories/${id}`]: null, ...moveAliases(null) }, `"${old}" deleted.`);
      });
    });
  }

  function toggleCategoryDetail(category) {
    state.activeCategory = state.activeCategory === category ? null : category;
    renderCategoryTotals(state.activeAudit);
  }

  function renderCategoryDetail(audit) {
    const el = $("categoryDetail");
    if (!el) return;
    const category = state.activeCategory;
    if (!category) { el.hidden = true; el.innerHTML = ""; return; }
    el.hidden = false;
    const rows = (audit?.transactions || []).filter((t) => t.category === category);
    const total = rows.reduce((n, t) => n + (t.moneyIn || t.moneyOut || 0), 0);
    el.innerHTML = `
      <div class="cd-head">
        <h3>${esc(category)} — ${rows.length} payment${rows.length === 1 ? "" : "s"}, ${money(total)}</h3>
        <div class="report-buttons">
          <button type="button" class="ghost" id="categoryPdfShort">Summary PDF</button>
          <button type="button" class="ghost" id="categoryPdfFull">Full PDF (everyone who paid)</button>
          <button type="button" class="secondary" id="downloadCategoryBtn">Excel list</button>
        </div>
      </div>
      <div class="table-wrap"><table><thead><tr>
        <th>Date</th><th>Name</th><th>AB reference</th><th>Bank reference</th><th>Sender</th><th>Amount</th><th>Narration</th>
      </tr></thead><tbody>${rows.length ? rows.map((t) => `<tr>
        <td>${esc(t.dateLabel || t.date || "")}</td>
        <td>${esc(t.detectedStudentName || t.counterpartyName || "Not stated")}</td>
        <td>${esc(t.paymentReference || "Not stated")}</td>
        <td>${esc(t.bankReference || t.reference || "")}</td>
        <td>${esc(t.sender || "Not stated")}</td>
        <td class="num">${money(t.moneyIn || t.moneyOut)}</td>
        <td>${esc(t.writtenPurpose || t.description || "")}</td>
      </tr>`).join("") : `<tr><td colspan="7" class="empty">No records.</td></tr>`}</tbody></table></div>
    `;
    labelCells();
    $("downloadCategoryBtn")?.addEventListener("click", () => downloadCategoryList(audit, category, rows));
    $("categoryPdfShort")?.addEventListener("click", () => downloadSectionPdf({ report: "category", category, detail: "short" }));
    $("categoryPdfFull")?.addEventListener("click", () => downloadSectionPdf({ report: "category", category, detail: "full" }));
  }

  function downloadCategoryList(audit, category, rows) {
    if (!global.XLSX) return toast("Export library not loaded. Refresh and try again.", "error");
    const data = rows.map((t) => ({
      Date: t.dateLabel || t.date || "",
      Name: t.detectedStudentName || t.counterpartyName || "Not stated",
      "AB Reference": t.paymentReference || "Not stated",
      "Bank Reference": t.bankReference || t.reference || "",
      Sender: t.sender || "Not stated",
      Amount: t.moneyIn || t.moneyOut || 0,
      Narration: t.writtenPurpose || t.description || ""
    }));
    const ws = global.XLSX.utils.json_to_sheet(data);
    ws["!cols"] = [{ wch: 14 }, { wch: 26 }, { wch: 20 }, { wch: 20 }, { wch: 22 }, { wch: 14 }, { wch: 40 }];
    const wb = global.XLSX.utils.book_new();
    const sheetName = category.replace(/[\\/*?:[\]]/g, "-").slice(0, 31) || "Category";
    global.XLSX.utils.book_append_sheet(wb, ws, sheetName);
    const safeName = category.replace(/[^\w]+/g, "_").slice(0, 60) || "category";
    const period = [audit?.statementPeriodFrom, audit?.statementPeriodTo].filter(Boolean).join("_to_");
    const fileName = `SoMAp_${safeName}_${audit?.bankName || "Bank"}_${period || audit?.year || ""}.xlsx`.replace(/\s+/g, "_");
    global.XLSX.writeFile(wb, fileName);
  }

  function renderAudit(audit) {
    document.body.classList.remove("parse-failed");
    $("parseFailure")?.setAttribute("hidden", "");
    if ($("downloadPdfBtn")) $("downloadPdfBtn").disabled = !audit?.validation?.valid;
    state.activeAudit = audit;
    if (audit) { global.SomapBankAuditEngine.applyPurposes(audit, state.purposeConfig); attachMatches(audit); }
    renderSummary(audit);
    renderPurposeSuggestions(audit);
    renderCustomMetrics(audit);
    renderCategoryTotals(audit);
    renderFindings(audit);
    const txns = audit?.transactions || [];
    renderTable("incomeBody", txns.filter((t) => t.moneyIn > 0), "No income transactions.");
    renderWithdrawalEvents(audit);
    renderTrace(audit);
    renderTable("reviewBody", audit?.reviewItems || [], "No review items.");
    renderTable("allTxnBody", txns, "No transaction register.");
    renderStudentTrace();
    renderAllocationSections(audit);
    labelCells();
    document.querySelectorAll("tbody:not(#studentTraceBody) [data-allocate]").forEach(btn => btn.addEventListener("click", () => allocate(btn.dataset.allocate)));
  }

  function renderStudentTrace() {
    const q = String($("studentSearch")?.value || "").toLowerCase().trim();
    const rows = (state.activeAudit?.transactions || []).filter((t) => {
      if (t.moneyIn <= 0) return false;
      if (!q) return true;
      return `${t.paymentReference || ""} ${t.bankReference || ""} ${t.detectedStudentName || ""} ${t.sender || ""} ${t.description || ""}`.toLowerCase().includes(q);
    });
    renderTable("studentTraceBody", rows, "No matching student/payment trace.");
    labelCells();
    $("studentTraceBody")?.querySelectorAll("[data-allocate]").forEach(btn => btn.addEventListener("click", () => allocate(btn.dataset.allocate)));
  }

  function renderSavedAudits() {
    const el = $("savedAudits");
    if (!el) return;
    el.innerHTML = state.audits.length ? state.audits.map((audit) => `<article class="audit-item">
      <div>
        <strong>${esc(audit.bankName || "Bank statement")}</strong>
        <span>${esc(audit.uploadedFileName || "")}</span>
        <small>${audit.uploadedAt ? new Date(audit.uploadedAt).toLocaleString() : ""} | ${audit.transactions?.length || 0} txns</small>
        <small>${audit.statementFile?.downloadUrl ? "Statement saved" : "Statement file not saved"} | ${audit.reportFile?.downloadUrl ? "PDF saved" : "PDF can be regenerated"}</small>
      </div>
      <div class="audit-actions">
        <button type="button" data-open="${esc(audit.id)}">Open</button>
        <button type="button" data-pdf="${esc(audit.id)}">PDF</button>
        ${audit.statementFile?.downloadUrl ? `<a href="${esc(audit.statementFile.downloadUrl)}" target="_blank" rel="noopener">Statement</a>` : ""}
        ${audit.reportFile?.downloadUrl ? `<a href="${esc(audit.reportFile.downloadUrl)}" target="_blank" rel="noopener">Saved PDF</a>` : ""}
        ${state.readOnly ? "" : `<button type="button" data-reparse="${esc(audit.id)}">Reparse Statement</button><button type="button" class="danger" data-delete="${esc(audit.id)}">Delete</button>`}
      </div>
    </article>`).join("") : `<p class="empty-box">No bank audits saved for ${esc(year())}.</p>`;
    el.querySelectorAll("[data-reparse]").forEach(btn => btn.addEventListener("click", () => reparseAudit(btn.dataset.reparse)));
    el.querySelectorAll("[data-open]").forEach((btn) => btn.addEventListener("click", () => openAudit(btn.dataset.open)));
    el.querySelectorAll("[data-pdf]").forEach((btn) => btn.addEventListener("click", () => downloadAuditPdf(btn.dataset.pdf)));
    el.querySelectorAll("[data-delete]").forEach((btn) => btn.addEventListener("click", () => deleteAudit(btn.dataset.delete)));
  }

  async function loadAudits() {
    try {
      state.audits = await global.SomapBankAuditStorage.listAudits(year());
      renderSavedAudits();
      if (!state.activeAudit && state.audits[0]) renderAudit(state.audits[0]);
      if (!state.audits[0]) renderAudit(null);
    } catch (error) {
      console.error(error);
      setStatus(`Could not load saved audits: ${error.message || error}`, "error");
    }
  }

  async function openAudit(id) {
    const audit = await global.SomapBankAuditStorage.getAudit(id, year());
    if (audit) { state.activeCategory = null; renderAudit(audit); }
  }

  // Section reports (Income, Withdrawals, a category, Review items, All transactions) for the open audit.
  async function downloadSectionPdf(opts) {
    const audit = state.activeAudit;
    if (!audit?.validation?.valid) return toast("Open or parse a validated statement first.", "error");
    try {
      global.SomapBankAuditEngine.applyPurposes(audit, state.purposeConfig);
      await global.SomapBankAuditPdf.download(audit, opts);
    } catch (error) {
      console.error(error);
      toast(error.message || "Could not create the PDF.", "error");
    }
  }

  async function downloadAuditPdf(id) {
    const audit = id ? await global.SomapBankAuditStorage.getAudit(id, year()) : state.activeAudit;
    if (!audit) return toast("Open or save an audit first.", "error");
    global.SomapBankAuditEngine.applyPurposes(audit, state.purposeConfig);
    await global.SomapBankAuditPdf.download(audit);
    if (audit.id && !audit.reportFile?.downloadUrl && !state.readOnly) {
      try {
        setStatus("Saving regenerated PDF to Google Drive...", "warn");
        audit._driveAccessToken = await global.SomapBankAuditStorage.requestDriveAccessToken();
        const blob = await global.SomapBankAuditPdf.toBlob(audit);
        const reportFile = await global.SomapBankAuditStorage.uploadAuditBlob(
          audit,
          blob,
          global.SomapBankAuditPdf.fileName(audit),
          "application/pdf",
          "reports"
        );
        await global.SomapBankAuditStorage.updateAudit(audit.id, { reportFile }, year());
        audit.reportFile = reportFile;
        delete audit._driveAccessToken;
        await loadAudits();
        setStatus("PDF saved to Google Drive.", "ok");
      } catch (error) {
        console.warn("Generated PDF downloaded but could not be saved to Google Drive", error);
      }
    }
  }

  async function deleteAudit(id) {
    if (!id || state.readOnly) return;
    const ok = global.confirm("Delete this saved bank audit? This does not affect other uploaded statements.");
    if (!ok) return;
    await global.SomapBankAuditStorage.deleteAudit(id, year());
    if (state.activeAudit?.id === id) state.activeAudit = null;
    await loadAudits();
  }

  function formSettings() {
    const existing = global.SomapBankAuditEngine.mergeSettings(state.settings || {}, year());
    if (Array.isArray(existing.remedialInstalments)) {
      // 2027+: the field holds the 4 instalment amounts ("50000, 30000, 30000, 10000").
      const typed = String($("setRemedial")?.value || "").split(/[,;\s]+/).map((v) => Number(v.replace(/[^\d.]/g, ""))).filter((n) => n > 0);
      if (typed.length === existing.remedialInstalments.length) existing.remedialInstalments = typed;
    } else {
      existing.remedialMonthlyAmount = Number($("setRemedial")?.value || existing.remedialMonthlyAmount);
    }
    existing.graduationGraduandAmount = Number($("setGradMain")?.value || existing.graduationGraduandAmount);
    existing.graduationOtherAmount = Number($("setGradOther")?.value || existing.graduationOtherAmount);
    existing.largeWithdrawalThreshold = Number($("setLargeWithdrawal")?.value || existing.largeWithdrawalThreshold);
    existing.weekendFlagEnabled = $("setWeekend")?.checked !== false;
    return existing;
  }

  function inferPeriod(transactions) {
    const dates = (transactions || [])
      .map((t) => t.date)
      .filter(Boolean)
      .sort();
    return {
      from: dates[0] || "",
      to: dates[dates.length - 1] || ""
    };
  }

  function fillSettings() {
    const s = global.SomapBankAuditEngine.mergeSettings(state.settings || {}, year());
    const remInput = $("setRemedial");
    const remLabel = global.document.querySelector('label[for="setRemedial"]');
    if (remInput && Array.isArray(s.remedialInstalments)) {
      remInput.type = "text";
      remInput.value = s.remedialInstalments.join(", ");
      if (remLabel) remLabel.textContent = `Remedial mikupuo ${year()} (Class 4, 6 & 7)`;
    } else if (remInput) {
      remInput.type = "number";
      remInput.value = s.remedialMonthlyAmount;
      if (remLabel) remLabel.textContent = "Remedial monthly amount";
    }
    if ($("setGradMain")) $("setGradMain").value = s.graduationGraduandAmount;
    if ($("setGradOther")) $("setGradOther").value = s.graduationOtherAmount;
    if ($("setLargeWithdrawal")) $("setLargeWithdrawal").value = s.largeWithdrawalThreshold;
    if ($("setWeekend")) $("setWeekend").checked = s.weekendFlagEnabled;
  }

  async function saveSettings() {
    state.settings = formSettings();
    await global.SomapBankAuditStorage.saveSettings(state.settings, year());
    toast("Bank audit settings saved.");
  }

  async function parseUpload() {
    if (state.readOnly) return toast("This account has read-only access.", "error");
    const file = $("statementFile")?.files?.[0];
    if (!file) return toast("Choose a PDF, Excel, or CSV bank statement first.", "error");
    state.parsed = null; state.parsedFile = file; state.diagnostics = null;
    $("parseBtn").disabled = true;
    $("parseBtn").textContent = "Parsing...";
    $("saveAuditBtn").disabled = true;
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith(".pdf")) setStatus("CRDB PDF detected. Using CRDB PDF transaction parser.", "warn");
    else if (lowerName.endsWith(".xls") || lowerName.endsWith(".xlsx")) setStatus("Excel statement detected. Reading structured worksheet columns.", "warn");
    else setStatus("Parsing statement. Please wait...", "warn");
    try {
      const parsed = await global.SomapBankAuditParser.parseFile(file);
      const analysis = global.SomapBankAuditEngine.analyze(parsed.rows, { settings: formSettings(), meta: parsed.meta, purposeConfig: state.purposeConfig });
      state.diagnostics = {fileName:file.name,parserVersion:global.SomapCrdb.VERSION,meta:parsed.meta,validation:analysis.validation,extractedText:parsed.extractedText,extraction:parsed.extraction};
      if (!analysis.validation.valid) { showParseFailure(analysis.validation.errors, parsed); return; }
      const inferredPeriod = inferPeriod(analysis.transactions);
      if (!$("periodFrom")?.value && inferredPeriod.from && $("periodFrom")) $("periodFrom").value = inferredPeriod.from;
      if (!$("periodTo")?.value && inferredPeriod.to && $("periodTo")) $("periodTo").value = inferredPeriod.to;
      const audit = {
        ...analysis,
        id: "",
        bankName: $("bankName")?.value || "CRDB",
        statementPeriodFrom: $("periodFrom")?.value || inferredPeriod.from || "",
        statementPeriodTo: $("periodTo")?.value || inferredPeriod.to || "",
        uploadedFileName: file.name,
        sourceType: parsed.sourceType,
        parserMeta: parsed.meta,
        extractedTextPreview: parsed.extractedText || "",
        schoolLogoUrl: currentLogoPath()
      };
      const duplicate = state.audits.find(a => parsed.meta.sourceHash && a.parserMeta?.sourceHash === parsed.meta.sourceHash);
      if (duplicate) { state.activeCategory = null; renderAudit(duplicate); setStatus('This original statement is already saved. Use Reparse Statement to create a new analysis version.', 'warn'); return; }
      state.parsed = audit;
      state.parsedFile = file;
      state.activeCategory = null;
      renderAudit(audit);
      setStatus(`Parsed ${analysis.transactions.length} transaction(s). Review the preview, then save this audit session.`, analysis.transactions.length ? "ok" : "warn");
      $("saveAuditBtn").disabled = !analysis.validation.valid;
    } catch (error) {
      console.error(error);
      showParseFailure([error.message || "Could not parse statement."]);
    } finally {
      $("parseBtn").disabled = false;
      $("parseBtn").textContent = document.body.classList.contains("parse-failed") ? "Retry Parse" : "Parse";
    }
  }


  function showParseFailure(errors, parsed) {
    state.parsed = null;
    renderAudit(null);
    document.body.classList.add('parse-failed');
    $('parseFailure')?.removeAttribute('hidden');
    setText('activeAuditTitle','Statement not yet analysed');
    setText('activeAuditMeta','Parsing validation failed. No financial totals have been saved.');
    setStatus('Parsing failed validation. ' + errors.join(' '),'error');
    $('saveAuditBtn').disabled = true;
    $('downloadPdfBtn').disabled = true;
    const meta=parsed?.meta || {}, rows=parsed?.rows || [];
    const counts=meta.counts || {};
    const isXls = parsed?.sourceType === 'xls' || parsed?.sourceType === 'xlsx';
    const lines = isXls ? [
      'Parsing failed validation.','',
      'Source type: ' + parsed.sourceType.toUpperCase(),
      'Rows read: ' + rows.length,
      'Credit rows read: ' + rows.filter(r=>r.moneyIn>0).length,
      'Debit rows read: ' + rows.filter(r=>r.moneyOut>0).length,
      'Extracted credits: ' + money(rows.reduce((n,r)=>n+r.moneyIn,0)),
      'Statement credits: ' + money(meta.statement?.totalCredits),
      'Extracted debits: ' + money(rows.reduce((n,r)=>n+r.moneyOut,0)),
      'Statement debits: ' + money(meta.statement?.totalDebits),
      ...errors
    ] : [
      'Header credit total: ' + money(meta.statement?.totalCredits),
      'Extracted credit total: ' + money(rows.reduce((n,r)=>n+r.moneyIn,0)),
      'Header debit total: ' + money(meta.statement?.totalDebits),
      'Extracted debit total: ' + money(rows.reduce((n,r)=>n+r.moneyOut,0)),
      'Posting-date candidates: ' + (counts.postingDateCandidates || 0),
      'Posting-time candidates: ' + (counts.postingTimeCandidates || 0),
      'REF blocks found: ' + (counts.refBlocks || 0),
      'Accounting rows found: ' + (counts.accountingRows || 0),
      'Valid transactions created: ' + rows.length,
      'Rejected blocks: ' + (counts.rejectedBlocks || 0),
      'Non-REF rows found: ' + (counts.nonRefRows || 0) + ' (bank charges ' + money(counts.nonRefDebitTotal || 0) + ')',
      ...errors
    ];
    setText('parserDiagnosticText',lines.join('\n'));
    if (!state.diagnostics) state.diagnostics={parserVersion:global.SomapCrdb.VERSION,errors};
  }
  function downloadDiagnostics() {
    if (!state.diagnostics) return;
    const blob=new Blob([JSON.stringify(state.diagnostics,null,2)],{type:'application/json'});
    const url=URL.createObjectURL(blob),link=document.createElement('a');
    link.href=url;link.download='SoMAp_CRDB_parser_diagnostics.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  async function saveParsedAudit() {
    if (!state.parsed?.validation?.valid || state.readOnly) return;
    const btn = $("saveAuditBtn");
    setBusy(btn, true, "Saving files...");
    try {
      setStatus("Requesting Google Drive permission...", "warn");
      const driveAccessToken = await global.SomapBankAuditStorage.requestDriveAccessToken();
      const auditId = state.parsed.id || (state.parsed.parserMeta?.sourceHash ? "statement_" + state.parsed.parserMeta.sourceHash : global.SomapBankAuditStorage.reserveAuditId(year()));
      let savedDraft = { ...state.parsed, id: auditId, auditId, _driveAccessToken: driveAccessToken };
      state.parsed.id = auditId;
      state.parsed.auditId = auditId;
      setStatus("Uploading original statement to Google Drive...", "warn");
      const statementFile = await global.SomapBankAuditStorage.uploadAuditFile(savedDraft, state.parsedFile, "statement");
      setStatus("Statement saved. Generating and saving PDF report...", "warn");
      const pdfBlob = await global.SomapBankAuditPdf.toBlob(savedDraft);
      const reportFile = await global.SomapBankAuditStorage.uploadAuditBlob(
        savedDraft,
        pdfBlob,
        global.SomapBankAuditPdf.fileName(savedDraft),
        "application/pdf",
        "reports"
      );
      const filesPatch = { statementFile, reportFile, storageSavedAt: Date.now() };
      delete savedDraft._driveAccessToken;
      const saved = await global.SomapBankAuditStorage.saveAudit({ ...savedDraft, ...filesPatch }, year());
      state.parsed = null;
      state.parsedFile = null;
      renderAudit(saved);
      await loadAudits();
      setStatus("Audit, original statement, and PDF report saved.", "ok");
      toast("This statement and its PDF report have been saved for later download.");
    } catch (error) {
      console.error(error);
      setStatus(`Save failed: ${error.message || error}`, "error");
      await loadAudits().catch(() => {});
      toast(error.message || "Could not save audit files.", "error");
    } finally {
      if (btn) {
        btn.textContent = btn.dataset.originalText || "Save Audit";
        btn.disabled = !state.parsed?.validation?.valid;
      }
    }
  }



  function attachMatches(audit) {
    for (const t of audit.transactions || []) {
      const norm = v => String(v || '').toLowerCase().replace(/[^a-z]/g,'');
      const name = norm(t.detectedStudentName);
      const matches = name ? state.students.filter(s => norm(s.name) === name) : [];
      t.matchSuggestions = matches.map(s => ({id:s.id,name:s.name,confidence:1}));
      const allocation = audit.allocations?.[t.id];
      t.allocationStatus = allocation ? 'Manually allocated' : 'Unallocated';
      t.studentMatch = allocation ? {name:allocation.parts.map(p => p.studentName).join(', '),confidence:1,confirmed:true} : matches.length === 1 ? {name:matches[0].name,confidence:1,confirmed:false} : null;
    }
  }
  async function allocate(id) {
    const audit=state.activeAudit, t=audit?.transactions?.find(t=>t.id===id);
    if (!t || state.readOnly) return;
    if (!audit.id) return toast('Save the validated audit before allocating payments.', 'error');
    const choices = '<option value="">Select child</option>' + state.students.map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name)+'</option>').join('');
    const result=await Swal.fire({title:'Match or split payment',width:800,html:
      '<p>'+esc(t.detectedStudentName)+' | '+esc(t.paymentReference)+' | '+money(t.moneyIn)+'</p><p>One row per child, month and category. Allocations must total the bank credit.</p><div id="allocationRows"></div><button type="button" id="addAllocation">Add split</button>',
      showCancelButton:true,confirmButtonText:'Save allocation',didOpen:()=>{
        const add=()=>{const row=document.createElement('div');row.className='allocation-row';row.innerHTML='<select data-child>'+choices+'</select><input data-month type="month" value="'+t.date.slice(0,7)+'"><select data-category>'+[...purposeCategoryNames(),'Unknown income'].map(n=>'<option>'+esc(n)+'</option>').join('')+'</select><input data-amount type="number" min="0.01" step="0.01" placeholder="Amount"><button type="button">Remove</button>';row.querySelector('button').onclick=()=>row.remove();$('allocationRows').appendChild(row);return row;};
        const row=add();row.querySelector('[data-amount]').value=t.moneyIn;row.querySelector('[data-category]').value=t.category;
        if(t.matchSuggestions?.length===1)row.querySelector('[data-child]').value=t.matchSuggestions[0].id;
        $('addAllocation').onclick=add;
      },preConfirm:()=>{
        const parts=[...document.querySelectorAll('.allocation-row')].map(row=>{const studentId=row.querySelector('[data-child]').value;return {studentId,studentName:state.students.find(s=>s.id===studentId)?.name || '',month:row.querySelector('[data-month]').value,category:row.querySelector('[data-category]').value,amount:Number(row.querySelector('[data-amount]').value)};});
        if(!parts.length || parts.some(p=>!p.studentId || !p.month || p.amount<=0 || !Number.isFinite(p.amount)) || Math.round(parts.reduce((n,p)=>n+p.amount,0)*100)!==Math.round(t.moneyIn*100)){Swal.showValidationMessage('Choose each child and month, and ensure positive allocations total the payment.');return false;}return parts;
      }});
    if(!result.isConfirmed)return;
    const allocation={parts:result.value,paymentReference:t.paymentReference || '',bankReference:t.bankReference || '',updatedAt:Date.now(),reviewer:state.user?.email || ''};
    await global.SomapBankAuditStorage.updateAudit(audit.id,{['allocations/'+id]:allocation,reportFile:null},year());
    audit.allocations={...(audit.allocations || {}),[id]:allocation};audit.reportFile=null;renderAudit(audit);
  }

  function labelCells() {
    document.querySelectorAll('table').forEach(table => {
      const labels = [...table.querySelectorAll('thead th')].map(x => x.textContent);
      table.querySelectorAll('tbody tr').forEach(row => [...row.children].forEach((cell,i) => cell.dataset.label = labels[i] || ''));
    });
  }
  function renderAllocationSections(audit) {
    const income = audit?.income || (audit?.transactions || []).filter(t => t.moneyIn > 0);
    const sections = [
      ['Payment has a name but purpose is unclear', t => t.detectedStudentName && t.category === 'Unknown income'],
      ['Purpose is known but child name is missing', t => !t.detectedStudentName && t.category !== 'Unknown income'],
      ['Child name not matched in SoMAp', t => !!t.detectedStudentName && !t.studentMatch?.confirmed],
      ['Neither name nor purpose is available', t => !t.detectedStudentName && t.category === 'Unknown income'],
      ['Multiple children or split-payment possibility', t => /\b(and|na)\b|[&/+]/i.test(t.detectedStudentName || '')]
    ];
    const el = $('allocationSections');
    if (el) el.innerHTML = sections.map(([title,filter]) => '<h2>' + esc(title) + '</h2><div class="table-wrap"><table><thead><tr><th>Date</th><th>Category</th><th>Name</th><th>Money in</th><th>Money out</th><th>References and narration</th><th>Review</th></tr></thead><tbody>' + (income.filter(filter).map(rowHtml).join('') || '<tr><td colspan="7">No records.</td></tr>') + '</tbody></table></div>').join('');
  }
  async function reparseAudit(id) {
    if (state.readOnly) return;
    try {
      const previous = await global.SomapBankAuditStorage.getAudit(id, year());
      let file = $('statementFile')?.files?.[0];
      if (previous.statementFile?.driveFileId) {
        const token = await global.SomapBankAuditStorage.requestDriveAccessToken();
        const response = await fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(previous.statementFile.driveFileId) + '?alt=media', {headers:{Authorization:'Bearer ' + token}});
        if (!response.ok) throw new Error('Original statement download failed. Select the original PDF and retry.');
        file = new File([await response.blob()], previous.uploadedFileName, {type:'application/pdf'});
      }
      if (!file) throw new Error('This legacy audit has no saved original. Select its original bank statement using the file chooser, then click Reparse Statement again.');
      setStatus('Reparsing original statement...', 'warn');
      const parsed = await global.SomapBankAuditParser.parseFile(file);
      if (previous.parserMeta?.sourceHash && previous.parserMeta.sourceHash !== parsed.meta.sourceHash) throw new Error('Selected file differs from the original statement.');
      const inferred = inferPeriod(parsed.rows.map(r => ({date:global.SomapBankAuditEngine.parseDate(r.date)?.toLocaleDateString('sv-SE')})));
      if (!previous.parserMeta?.sourceHash && ((previous.statementPeriodFrom && previous.statementPeriodFrom !== inferred.from) || (previous.statementPeriodTo && previous.statementPeriodTo !== inferred.to))) throw new Error('Selected statement period differs from this saved audit.');
      const analysis = global.SomapBankAuditEngine.analyze(parsed.rows, {settings:formSettings(),meta:parsed.meta,purposeConfig:state.purposeConfig});
      if (!analysis.validation.valid) throw new Error('Parsing failed validation. ' + analysis.validation.errors.join(' '));
      let statementFile = previous.statementFile;
      if (!statementFile?.driveFileId) {
        const token = await global.SomapBankAuditStorage.requestDriveAccessToken();
        statementFile = await global.SomapBankAuditStorage.uploadAuditFile({...previous,_driveAccessToken:token},file,'statement');
      }
      const period = inferPeriod(analysis.transactions);
      const saved = await global.SomapBankAuditStorage.reparseAudit(id, {...analysis, parserMeta:parsed.meta, statementFile, statementPeriodFrom:period.from, statementPeriodTo:period.to, reportFile:null}, year());
      renderAudit(saved); await loadAudits();
      setStatus('Statement reparsed successfully. Previous analysis preserved in history; statement ID unchanged.', 'ok');
    } catch(error) { setStatus(error.message || String(error), 'error'); }
  }

  function bindTabs() {
    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll("[data-panel]").forEach((panel) => panel.classList.toggle("active", panel.dataset.panel === btn.dataset.tab));
      });
    });
  }

  async function initYearSelect() {
    const select = $("auditYear");
    if (select && global.somapYearContext?.attachYearDropdown) {
      global.somapYearContext.attachYearDropdown(select);
      select.addEventListener("change", async () => {
        state.activeAudit = null;
        state.activeCategory = null;
        state.settings = await global.SomapBankAuditStorage.getSettings(year());
        fillSettings();
        await loadAudits();
      });
    }
  }

  async function start(user) {
    state.user = user;
    const activeSchool = school();
    if (!activeSchool?.id) {
      location.href = "../somapappv1multischool/multischool.html";
      return;
    }
    const profile = await fetchProfile(user);
    state.role = normalizeRole(profile.role || localStorage.getItem("role") || "");
    state.readOnly = !allowedRole(state.role);
    if (state.readOnly) document.body.classList.add("read-only");
    setText("schoolName", activeSchool.name || activeSchool.schoolName || activeSchool.id);
    setText("userRole", state.readOnly ? "Read-only" : state.role || "authorized");
    try {
      const snap = await db().ref(global.SomapBankAuditStorage.path('students')).once('value');
      state.students = Object.entries(snap.val() || {}).map(([id,s]) => ({id,name:s.fullName || s.name || [s.firstName,s.middleName,s.lastName].filter(Boolean).join(' ')})).filter(s=>s.name);
    } catch(error) { setStatus('Student directory could not be loaded; matching is unavailable. ' + error.message, 'warn'); }
    await initYearSelect();
    state.settings = await global.SomapBankAuditStorage.getSettings(year());
    fillSettings();
    try { state.purposeConfig = await global.SomapBankAuditStorage.getPurposeConfig(); }
    catch (error) { setStatus('Saved payment types could not be loaded; only built-in purposes apply. ' + (error.message || error), 'warn'); }
    renderPurposeSettings();
    renderCustomMetrics(null);
    await loadAudits();
  }

  function bind() {
    bindTabs();
    $("downloadDiagnosticsBtn")?.addEventListener("click", downloadDiagnostics);
    $("parseBtn")?.addEventListener("click", parseUpload);
    $("saveAuditBtn")?.addEventListener("click", saveParsedAudit);
    $("downloadPdfBtn")?.addEventListener("click", () => downloadAuditPdf());
    document.querySelectorAll("[data-report]").forEach((btn) => btn.addEventListener("click", () =>
      downloadSectionPdf({ report: btn.dataset.report, detail: btn.dataset.detail || "short" })));
    $("saveSettingsBtn")?.addEventListener("click", saveSettings);
    $("studentSearch")?.addEventListener("input", renderStudentTrace);
  }

  document.addEventListener("DOMContentLoaded", () => {
    bind();
    firebase.auth().onAuthStateChanged((user) => {
      if (!user) {
        setStatus("Please sign in before using the Bank Audit & Analyzer.", "error");
        return;
      }
      start(user).catch((error) => {
        console.error(error);
        setStatus(error.message || "Analyzer failed to load.", "error");
      });
    });
  });
})(window);
