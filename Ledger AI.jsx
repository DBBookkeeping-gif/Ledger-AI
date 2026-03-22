import React, { useState } from "react";

const SYSTEM_PROMPT = `You are an expert bookkeeper with deep knowledge of GAAP and the standard QuickBooks Online chart of accounts for small businesses.

You will receive a JSON array of transactions, each with "description" and "amount" fields.

Return a JSON array where each object has:
- "description": string — the original description
- "amount": number — the dollar amount (positive)
- "account_name": string — QBO-style account name (e.g. "Office Supplies", "Meals & Entertainment", "Accounts Receivable", "Sales Revenue")
- "account_number": number — standard QBO account number (1000s=assets, 2000s=liabilities, 3000s=equity, 4000s=revenue, 5000s=COGS, 6000-8000s=expenses)
- "account_type": one of exactly: "Asset", "Liability", "Equity", "Revenue", "Cost of Goods Sold", "Expense"
- "entry_side": "DEBIT" or "CREDIT" — from the business's perspective on the non-cash account (e.g. expense = DEBIT to expense account, revenue = CREDIT to revenue account)
- "confidence": "High", "Medium", or "Low"
- "note": string — one sentence max explaining the categorization or flagging anything unusual
- "flag": boolean — true if anomalous, a likely duplicate, an owner draw, or otherwise needs human review

Return ONLY a valid JSON array. No markdown fences, no explanation, no preamble.`;

const EXAMPLE_ROWS = [
  { description: "Office Depot supplies purchase", amount: "47.23" },
  { description: "Chase Ink card annual fee", amount: "95.00" },
  { description: "Client payment from Riverside LLC", amount: "2400.00" },
  { description: "Lunch with client at Applebee's", amount: "63.50" },
  { description: "AWS hosting invoice", amount: "112.00" },
  { description: "Owner draw transfer", amount: "1500.00" },
  { description: "Payroll - Jane Smith", amount: "2200.00" },
  { description: "QuickBooks Online subscription", amount: "35.00" },
  { description: "Client payment from Riverside LLC", amount: "2400.00" },
  { description: "Purchase of new laptop for office", amount: "1349.99" },
];

const TYPE_COLORS = {
  Asset:               { bg: "#0f1f10", text: "#4ade80", border: "#14532d" },
  Liability:           { bg: "#1f0f0f", text: "#f87171", border: "#7f1d1d" },
  Equity:              { bg: "#0f0f1f", text: "#a5b4fc", border: "#312e81" },
  Revenue:             { bg: "#0a1a14", text: "#34d399", border: "#064e3b" },
  "Cost of Goods Sold":{ bg: "#1a1505", text: "#fbbf24", border: "#78350f" },
  Expense:             { bg: "#1a0f05", text: "#fb923c", border: "#7c2d12" },
};

// Standard QBO chart of accounts for override dropdown
const QBO_ACCOUNTS = [
  { group: "Assets",    accounts: ["Checking", "Savings", "Accounts Receivable", "Undeposited Funds", "Inventory", "Prepaid Expenses", "Equipment", "Furniture & Fixtures", "Vehicles"] },
  { group: "Liabilities", accounts: ["Accounts Payable", "Credit Card", "Payroll Liabilities", "Sales Tax Payable", "Notes Payable", "Deferred Revenue"] },
  { group: "Equity",    accounts: ["Owner's Equity", "Owner's Draw", "Retained Earnings", "Common Stock"] },
  { group: "Revenue",   accounts: ["Sales Revenue", "Service Revenue", "Other Income", "Interest Income"] },
  { group: "COGS",      accounts: ["Cost of Goods Sold", "Cost of Labor", "Materials & Supplies"] },
  { group: "Expenses",  accounts: ["Advertising & Marketing", "Bank Charges", "Dues & Subscriptions", "Insurance", "Internet & Telephone", "Meals & Entertainment", "Office Supplies", "Payroll Expenses", "Professional Fees", "Rent", "Repairs & Maintenance", "Software", "Travel", "Utilities", "Vehicle Expenses", "Depreciation", "Miscellaneous"] },
];

const emptyRow = () => ({ description: "", amount: "", id: Math.random() });

// Common column name patterns across QBO, Chase, BoA, Wells Fargo exports
const DESC_ALIASES  = ["description", "memo", "name", "payee", "transaction", "details", "narrative", "particulars", "merchant"];
const AMT_ALIASES   = ["amount", "debit", "credit", "transaction amount", "amt", "value", "sum"];

function parseCSV(text) {
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) throw new Error("CSV must have a header row and at least one data row.");
  // Basic CSV splitter — handles quoted fields
  const splitLine = line => {
    const result = [];
    let cur = "", inQuote = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { inQuote = !inQuote; continue; }
      if (ch === "," && !inQuote) { result.push(cur.trim()); cur = ""; continue; }
      cur += ch;
    }
    result.push(cur.trim());
    return result;
  };
  const headers = splitLine(lines[0]).map(h => h.toLowerCase().replace(/[^a-z ]/g, "").trim());
  const dataRows = lines.slice(1).map(splitLine);
  return { headers, dataRows, rawHeaders: splitLine(lines[0]) };
}

function autoDetectColumns(headers) {
  const descIdx  = headers.findIndex(h => DESC_ALIASES.some(a => h.includes(a)));
  const amtIdx   = headers.findIndex(h => AMT_ALIASES.some(a => h.includes(a)));
  return { descIdx, amtIdx };
}

export default function AIBookkeeper() {
  const [rows, setRows] = useState([emptyRow(), emptyRow(), emptyRow()]);
  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);
  // overrides: { [rowIndex]: { account_name, entry_side, reviewer_note, reviewed } }
  const [overrides, setOverrides] = useState({});
  const [expandedFlag, setExpandedFlag] = useState(null); // index of open review panel
  // CSV upload state
  const [csvData, setCsvData] = useState(null);       // { headers, dataRows, rawHeaders }
  const [colMap, setColMap] = useState({ desc: "", amt: "" });
  const [showMapper, setShowMapper] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = React.useRef(null);

  function handleCSVFile(file) {
    if (!file || !file.name.endsWith(".csv")) {
      setError("Please upload a .csv file.");
      return;
    }
    const reader = new FileReader();
    reader.onload = e => {
      try {
        const parsed = parseCSV(e.target.result);
        const { descIdx, amtIdx } = autoDetectColumns(parsed.headers);
        setCsvData(parsed);
        if (descIdx !== -1 && amtIdx !== -1) {
          // Auto-detected — load straight into rows
          applyCSVColumns(parsed, descIdx, amtIdx);
          setShowMapper(false);
        } else {
          // Need user to map columns
          setColMap({
            desc: descIdx !== -1 ? String(descIdx) : "",
            amt:  amtIdx  !== -1 ? String(amtIdx)  : "",
          });
          setShowMapper(true);
        }
        setError(null);
      } catch (err) {
        setError(err.message || "Failed to parse CSV.");
      }
    };
    reader.readAsText(file);
  }

  function applyCSVColumns(data, descIdx, amtIdx) {
    const src = data || csvData;
    const newRows = src.dataRows
      .map(cols => ({
        description: (cols[descIdx] || "").trim(),
        amount: (cols[amtIdx] || "").replace(/[^0-9.]/g, "").trim(),
        id: Math.random(),
      }))
      .filter(r => r.description && r.amount);
    if (!newRows.length) { setError("No valid rows found with the selected columns."); return; }
    setRows(newRows);
    setResults(null);
    setShowMapper(false);
  }

  function updateRow(id, field, value) {
    setRows(prev => prev.map(r => r.id === id ? { ...r, [field]: value } : r));
  }
  function addRow() {
    setRows(prev => [...prev, emptyRow()]);
  }
  function removeRow(id) {
    setRows(prev => prev.length > 1 ? prev.filter(r => r.id !== id) : prev);
  }
  function loadExample() {
    setRows(EXAMPLE_ROWS.map(r => ({ ...r, id: Math.random() })));
    setResults(null);
    setError(null);
  }
  function clearAll() {
    setRows([emptyRow(), emptyRow(), emptyRow()]);
    setResults(null);
    setError(null);
    setOverrides({});
    setExpandedFlag(null);
  }

  function setOverride(i, field, value) {
    setOverrides(prev => ({ ...prev, [i]: { ...prev[i], [field]: value } }));
  }

  function markReviewed(i) {
    setOverrides(prev => ({ ...prev, [i]: { ...prev[i], reviewed: true } }));
    setExpandedFlag(null);
  }

  // Merge AI result with any manual overrides for export
  function resolvedRow(r, i) {
    const ov = overrides[i] || {};
    return {
      ...r,
      account_name: ov.account_name || r.account_name,
      entry_side:   ov.entry_side   || r.entry_side,
      reviewer_note: ov.reviewer_note || "",
      reviewed: ov.reviewed || false,
    };
  }

  async function analyze() {
    const valid = rows.filter(r => r.description.trim() && r.amount.trim());
    if (!valid.length) return;

    const payload = valid.map(r => ({
      description: r.description.trim(),
      amount: parseFloat(r.amount.replace(/[^0-9.]/g, "")) || 0,
    }));

    setLoading(true);
    setError(null);
    setResults(null);
    setOverrides({});
    setExpandedFlag(null);

    try {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-sonnet-4-20250514",
          max_tokens: 4096,
          system: SYSTEM_PROMPT,
          messages: [{
            role: "user",
            content: `Categorize these transactions:\n${JSON.stringify(payload, null, 2)}`,
          }],
        }),
      });

      if (!res.ok) {
        const errBody = await res.text();
        throw new Error(`API ${res.status}: ${errBody}`);
      }

      const data = await res.json();
      const raw = (data.content || []).map(b => b.text || "").join("").trim();
      const clean = raw.replace(/^```[a-z]*\n?/i, "").replace(/```$/g, "").trim();

      let parsed;
      try {
        parsed = JSON.parse(clean);
      } catch {
        // Recover whatever complete objects exist if response was truncated
        const lastClose = clean.lastIndexOf("}");
        if (lastClose !== -1) {
          parsed = JSON.parse(clean.slice(0, lastClose + 1) + "]");
        } else {
          throw new Error("Could not parse the model response as JSON.");
        }
      }
      setResults(parsed);
    } catch (e) {
      setError(e.message || "Unknown error.");
    } finally {
      setLoading(false);
    }
  }

  function copyCSV() {
    if (!results) return;
    const header = "Description,Amount,Account Name,Account #,Account Type,Entry Side,Confidence,Flagged,Reviewed,Reviewer Note,AI Note";
    const body = results.map((r, i) => {
      const res = resolvedRow(r, i);
      return [
        `"${res.description}"`, res.amount, `"${res.account_name}"`, r.account_number,
        r.account_type, res.entry_side, r.confidence,
        r.flag ? "YES" : "",
        res.reviewed ? "YES" : "",
        `"${res.reviewer_note}"`,
        `"${r.note}"`,
      ].join(",");
    });
    navigator.clipboard.writeText([header, ...body].join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const flagCount    = results?.filter(r => r.flag).length ?? 0;
  const reviewedCount = Object.values(overrides).filter(o => o.reviewed).length;
  const totalAmt     = results?.reduce((s, r) => s + Number(r.amount), 0) ?? 0;
  const validCount   = rows.filter(r => r.description.trim() && r.amount.trim()).length;

  const S = {
    page: {
      minHeight: "100vh", background: "#080b0f", color: "#dde3ed",
      fontFamily: "'DM Mono', 'Fira Mono', monospace",
    },
    topbar: {
      borderBottom: "1px solid #161d28", background: "#0b0e14",
      padding: "18px 28px", display: "flex", alignItems: "center", justifyContent: "space-between",
    },
    logo: {
      width: 34, height: 34, borderRadius: 7,
      background: "linear-gradient(135deg, #f59e0b, #b45309)",
      display: "flex", alignItems: "center", justifyContent: "center",
      fontSize: 17, fontWeight: 900, color: "#080b0f",
    },
    body: { maxWidth: 1060, margin: "0 auto", padding: "28px 28px" },
    card: { background: "#0b0e14", border: "1px solid #161d28", borderRadius: 10, overflow: "hidden", marginBottom: 20 },
    cardHead: {
      padding: "11px 18px", background: "#0d1119", borderBottom: "1px solid #161d28",
      display: "flex", alignItems: "center", justifyContent: "space-between",
    },
    label: { fontSize: 10, color: "#4a5568", letterSpacing: "0.1em" },
    ghostBtn: {
      fontSize: 10, color: "#f59e0b", background: "none", border: "1px solid #78350f",
      borderRadius: 4, padding: "4px 10px", cursor: "pointer", fontFamily: "inherit",
      letterSpacing: "0.08em",
    },
    inputField: {
      background: "#080b0f", border: "1px solid #1a2233",
      borderRadius: 5, color: "#dde3ed", fontSize: 12,
      padding: "8px 10px", fontFamily: "inherit", outline: "none",
      width: "100%", boxSizing: "border-box",
      appearance: "none", WebkitAppearance: "none",
    },
    colHead: { fontSize: 9, color: "#374151", letterSpacing: "0.12em", padding: "9px 12px" },
  };

  return (
    <div style={S.page}>
      {/* topbar */}
      <div style={S.topbar}>
        <div style={{ display: "flex", alignItems: "center", gap: 11 }}>
          <div style={S.logo}>₿</div>
          <div>
            <div style={{ fontSize: 14, fontWeight: 600, letterSpacing: "0.06em", color: "#f1f5f9" }}>LEDGER.AI</div>
            <div style={{ fontSize: 9, color: "#374151", letterSpacing: "0.1em" }}>QBO TRANSACTION CATEGORIZER</div>
          </div>
        </div>
        <div style={{ fontSize: 9, color: "#1e2a3a", letterSpacing: "0.08em" }}>POWERED BY CLAUDE</div>
      </div>

      <div style={S.body}>

        {/* ── csv upload zone ── */}
        <div
          style={{
            ...S.card,
            border: dragOver ? "1px solid #f59e0b" : "1px dashed #1e2a3a",
            background: dragOver ? "rgba(245,158,11,0.04)" : "#0b0e14",
            cursor: "pointer", transition: "all 0.2s",
          }}
          onClick={() => fileInputRef.current?.click()}
          onDragOver={e => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={e => {
            e.preventDefault();
            setDragOver(false);
            handleCSVFile(e.dataTransfer.files[0]);
          }}
        >
          <div style={{ padding: "22px 20px", display: "flex", alignItems: "center", gap: 16 }}>
            <div style={{
              width: 40, height: 40, borderRadius: 8, flexShrink: 0,
              background: "#0d1119", border: "1px solid #1e2a3a",
              display: "flex", alignItems: "center", justifyContent: "center",
              fontSize: 18,
            }}>📂</div>
            <div>
              <div style={{ fontSize: 12, color: "#94a3b8", marginBottom: 3 }}>
                Drop a CSV file here or <span style={{ color: "#f59e0b" }}>click to browse</span>
              </div>
              <div style={{ fontSize: 10, color: "#374151", lineHeight: 1.6 }}>
                Works with QBO transaction exports, Chase, Bank of America, Wells Fargo, and most bank CSV formats.
                Description and amount columns are auto-detected.
              </div>
            </div>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv"
            style={{ display: "none" }}
            onChange={e => handleCSVFile(e.target.files[0])}
          />
        </div>

        {/* ── column mapper (shown when auto-detect fails) ── */}
        {showMapper && csvData && (
          <div style={{ ...S.card, border: "1px solid #78350f" }}>
            <div style={{ ...S.cardHead, borderColor: "#78350f" }}>
              <span style={S.label}>COLUMN MAPPING — SELECT WHICH COLUMNS TO USE</span>
              <button
                style={{ ...S.ghostBtn, color: "#64748b", borderColor: "#1e2a3a" }}
                onClick={() => setShowMapper(false)}
              >DISMISS</button>
            </div>
            <div style={{ padding: "16px 18px", display: "flex", gap: 16, alignItems: "flex-end", flexWrap: "wrap" }}>
              <div style={{ flex: 1, minWidth: 200 }}>
                <div style={{ fontSize: 9, color: "#4a5568", letterSpacing: "0.1em", marginBottom: 6 }}>DESCRIPTION COLUMN</div>
                <select
                  style={{ ...S.inputField, cursor: "pointer" }}
                  value={colMap.desc}
                  onChange={e => setColMap(m => ({ ...m, desc: e.target.value }))}
                >
                  <option value="">— select —</option>
                  {csvData.rawHeaders.map((h, i) => (
                    <option key={i} value={i}>{h}</option>
                  ))}
                </select>
              </div>
              <div style={{ flex: 1, minWidth: 200 }}>
                <div style={{ fontSize: 9, color: "#4a5568", letterSpacing: "0.1em", marginBottom: 6 }}>AMOUNT COLUMN</div>
                <select
                  style={{ ...S.inputField, cursor: "pointer" }}
                  value={colMap.amt}
                  onChange={e => setColMap(m => ({ ...m, amt: e.target.value }))}
                >
                  <option value="">— select —</option>
                  {csvData.rawHeaders.map((h, i) => (
                    <option key={i} value={i}>{h}</option>
                  ))}
                </select>
              </div>
              <button
                style={{
                  padding: "9px 22px",
                  background: colMap.desc !== "" && colMap.amt !== "" ? "linear-gradient(135deg, #f59e0b, #b45309)" : "#161d28",
                  color: colMap.desc !== "" && colMap.amt !== "" ? "#080b0f" : "#374151",
                  border: "none", borderRadius: 6, fontSize: 11, fontWeight: 700,
                  letterSpacing: "0.1em", cursor: colMap.desc !== "" && colMap.amt !== "" ? "pointer" : "not-allowed",
                  fontFamily: "inherit", flexShrink: 0,
                }}
                disabled={colMap.desc === "" || colMap.amt === ""}
                onClick={() => applyCSVColumns(null, Number(colMap.desc), Number(colMap.amt))}
              >APPLY →</button>
            </div>
            {/* preview first 3 rows */}
            <div style={{ padding: "0 18px 16px" }}>
              <div style={{ fontSize: 9, color: "#374151", letterSpacing: "0.1em", marginBottom: 6 }}>
                PREVIEW — FIRST 3 ROWS
              </div>
              <div style={{ border: "1px solid #0f1520", borderRadius: 6, overflow: "hidden" }}>
                <div style={{ display: "grid", gridTemplateColumns: `repeat(${csvData.rawHeaders.length}, 1fr)`, background: "#0d1119", borderBottom: "1px solid #0f1520" }}>
                  {csvData.rawHeaders.map((h, i) => (
                    <span key={i} style={{ fontSize: 9, color: "#4a5568", padding: "6px 10px", letterSpacing: "0.08em", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h}</span>
                  ))}
                </div>
                {csvData.dataRows.slice(0, 3).map((row, i) => (
                  <div key={i} style={{ display: "grid", gridTemplateColumns: `repeat(${csvData.rawHeaders.length}, 1fr)`, borderBottom: i < 2 ? "1px solid #0f1520" : "none" }}>
                    {row.map((cell, j) => (
                      <span key={j} style={{ fontSize: 10, color: "#64748b", padding: "6px 10px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{cell}</span>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ── input card ── */}
        <div style={S.card}>
          <div style={S.cardHead}>
            <span style={S.label}>TRANSACTIONS — DESCRIPTION + AMOUNT PER ROW</span>
            <div style={{ display: "flex", gap: 8 }}>
              <button style={S.ghostBtn} onClick={loadExample}>LOAD EXAMPLE</button>
              <button style={{ ...S.ghostBtn, color: "#64748b", borderColor: "#1e2a3a" }} onClick={clearAll}>CLEAR</button>
            </div>
          </div>

          {/* column headers */}
          <div style={{
            display: "grid", gridTemplateColumns: "1fr 140px 36px",
            gap: 8, padding: "0 16px", background: "#0d1119", borderBottom: "1px solid #0f1520",
          }}>
            <span style={S.colHead}>DESCRIPTION</span>
            <span style={S.colHead}>AMOUNT ($)</span>
            <span style={S.colHead} />
          </div>

          {/* rows */}
          <div style={{ padding: "10px 16px", display: "flex", flexDirection: "column", gap: 6 }}>
            {rows.map((row, i) => (
              <div key={row.id} style={{ display: "grid", gridTemplateColumns: "1fr 140px 36px", gap: 8, alignItems: "center" }}>
                <input
                  style={S.inputField}
                  placeholder="e.g. Office Depot supplies purchase"
                  value={row.description}
                  onChange={e => updateRow(row.id, "description", e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter" && i === rows.length - 1) addRow(); }}
                />
                <input
                  style={{ ...S.inputField, textAlign: "right" }}
                  placeholder="0.00"
                  value={row.amount}
                  onChange={e => updateRow(row.id, "amount", e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter") addRow(); }}
                />
                <button
                  onClick={() => removeRow(row.id)}
                  style={{
                    background: "none", border: "1px solid #1a2233", borderRadius: 5,
                    color: "#374151", cursor: "pointer", fontSize: 16,
                    width: 36, height: 36, display: "flex", alignItems: "center", justifyContent: "center",
                  }}
                  onMouseEnter={e => { e.currentTarget.style.color = "#f87171"; e.currentTarget.style.borderColor = "#7f1d1d"; }}
                  onMouseLeave={e => { e.currentTarget.style.color = "#374151"; e.currentTarget.style.borderColor = "#1a2233"; }}
                >×</button>
              </div>
            ))}
          </div>

          {/* action strip */}
          <div style={{
            padding: "10px 16px 16px", display: "flex", alignItems: "center",
            gap: 10, borderTop: "1px solid #0f1520",
          }}>
            <button
              onClick={addRow}
              style={{ ...S.ghostBtn, color: "#64748b", borderColor: "#1a2233" }}
            >+ ADD ROW</button>
            <span style={{ flex: 1 }} />
            {validCount > 0 && (
              <span style={{ fontSize: 10, color: "#374151" }}>
                {validCount} transaction{validCount !== 1 ? "s" : ""} ready
              </span>
            )}
            <button
              style={{
                padding: "10px 26px",
                background: loading || validCount === 0 ? "#161d28" : "linear-gradient(135deg, #f59e0b, #b45309)",
                color: loading || validCount === 0 ? "#374151" : "#080b0f",
                border: "none", borderRadius: 6,
                fontSize: 11, fontWeight: 700, letterSpacing: "0.1em",
                cursor: loading || validCount === 0 ? "not-allowed" : "pointer",
                fontFamily: "inherit",
              }}
              disabled={loading || validCount === 0}
              onClick={analyze}
            >
              {loading ? "ANALYZING…" : "CATEGORIZE →"}
            </button>
            {results && (
              <button
                style={{
                  padding: "10px 18px", background: "none",
                  color: copied ? "#34d399" : "#4a5568",
                  border: `1px solid ${copied ? "#065f46" : "#161d28"}`,
                  borderRadius: 6, fontSize: 10, letterSpacing: "0.08em",
                  cursor: "pointer", fontFamily: "inherit",
                }}
                onClick={copyCSV}
              >
                {copied ? "✓ COPIED" : "EXPORT CSV"}
              </button>
            )}
          </div>
        </div>

        {/* ── error ── */}
        {error && (
          <div style={{
            padding: "14px 18px", borderRadius: 8, marginBottom: 20,
            background: "#1f0f0f", border: "1px solid #7f1d1d",
            color: "#f87171", fontSize: 11, lineHeight: 1.7,
          }}>
            <strong>ERROR — </strong>{error}
          </div>
        )}

        {/* ── summary bar ── */}
        {results && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 12, marginBottom: 20 }}>
            {[
              { label: "TRANSACTIONS", val: results.length, color: "#94a3b8" },
              { label: "TOTAL VOLUME", val: `$${totalAmt.toLocaleString("en-US", { minimumFractionDigits: 2 })}`, color: "#f59e0b" },
              { label: "FLAGGED", val: `${reviewedCount}/${flagCount}`, color: flagCount === 0 ? "#4ade80" : reviewedCount === flagCount ? "#4ade80" : "#f87171" },
              { label: "AVG CONFIDENCE", val: (() => {
                const s = { High: 3, Medium: 2, Low: 1 };
                const l = { 3: "HIGH", 2: "MED", 1: "LOW" };
                return l[Math.round(results.reduce((a, r) => a + (s[r.confidence] || 2), 0) / results.length)] || "MED";
              })(), color: "#818cf8" },
            ].map(({ label, val, color }) => (
              <div key={label} style={{ ...S.card, marginBottom: 0, padding: "16px 18px" }}>
                <div style={{ fontSize: 9, color: "#374151", letterSpacing: "0.12em", marginBottom: 8 }}>{label}</div>
                <div style={{ fontSize: 22, fontWeight: 700, color }}>{val}</div>
              </div>
            ))}
          </div>
        )}

        {/* ── results table ── */}
        {results && (
          <div style={S.card}>
            <div style={S.cardHead}>
              <span style={S.label}>RESULTS — AI CATEGORIZATION</span>
              {flagCount > 0 && reviewedCount < flagCount && (
                <span style={{ fontSize: 10, color: "#f87171" }}>
                  {flagCount - reviewedCount} flagged item{flagCount - reviewedCount !== 1 ? "s" : ""} need review
                </span>
              )}
              {flagCount > 0 && reviewedCount === flagCount && (
                <span style={{ fontSize: 10, color: "#4ade80" }}>✓ all flags reviewed</span>
              )}
            </div>

            {/* column headers */}
            <div style={{
              display: "grid", gridTemplateColumns: "2fr 100px 1.6fr 70px 1.1fr 80px 70px",
              gap: 6, background: "#0d1119", borderBottom: "1px solid #0f1520",
            }}>
              {["DESCRIPTION", "AMOUNT", "ACCOUNT", "ACCT #", "TYPE", "ENTRY", "CONF."].map(h => (
                <span key={h} style={S.colHead}>{h}</span>
              ))}
            </div>

            {results.map((r, i) => {
              const ov = overrides[i] || {};
              const isReviewed = ov.reviewed || false;
              const isExpanded = expandedFlag === i;
              const displayAccount = ov.account_name || r.account_name;
              const displayEntry   = ov.entry_side   || r.entry_side;
              const c = TYPE_COLORS[r.account_type] || TYPE_COLORS.Expense;

              return (
                <div key={i} style={{ borderBottom: i < results.length - 1 ? "1px solid #0f1520" : "none" }}>
                  {/* main row */}
                  <div style={{
                    display: "grid", gridTemplateColumns: "2fr 100px 1.6fr 70px 1.1fr 80px 70px",
                    gap: 6, padding: "12px 12px", alignItems: "start",
                    background: isReviewed ? "rgba(52,211,153,0.03)" : r.flag ? "rgba(239,68,68,0.04)" : "transparent",
                    cursor: r.flag && !isReviewed ? "pointer" : "default",
                  }}
                  onClick={() => { if (r.flag && !isReviewed) setExpandedFlag(isExpanded ? null : i); }}
                  >
                    <div>
                      <div style={{ fontSize: 12, color: "#dde3ed", lineHeight: 1.4 }}>
                        {isReviewed
                          ? <span style={{ color: "#34d399", marginRight: 5, fontSize: 10 }}>✓</span>
                          : r.flag
                          ? <span style={{ color: "#f87171", marginRight: 5, fontSize: 10 }}>⚠</span>
                          : null
                        }
                        {r.description}
                        {r.flag && !isReviewed && (
                          <span style={{ fontSize: 9, color: "#f59e0b", marginLeft: 8, letterSpacing: "0.08em" }}>
                            {isExpanded ? "▲ CLOSE" : "▼ REVIEW"}
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 10, color: "#374151", marginTop: 3, lineHeight: 1.5 }}>{r.note}</div>
                    </div>
                    <div style={{ fontSize: 12, color: "#f59e0b", fontWeight: 600, paddingTop: 1 }}>
                      ${Number(r.amount).toLocaleString("en-US", { minimumFractionDigits: 2 })}
                    </div>
                    <div style={{ fontSize: 12, color: isReviewed && ov.account_name ? "#34d399" : "#c4cdd8", paddingTop: 1 }}>
                      {displayAccount}
                    </div>
                    <div style={{ fontSize: 11, color: "#4a5568", paddingTop: 2 }}>{r.account_number}</div>
                    <div style={{
                      display: "inline-flex", padding: "3px 7px", borderRadius: 4,
                      fontSize: 9, fontWeight: 600, letterSpacing: "0.07em",
                      background: c.bg, color: c.text, border: `1px solid ${c.border}`,
                      width: "fit-content", marginTop: 1,
                    }}>
                      {r.account_type === "Cost of Goods Sold" ? "COGS" : r.account_type.toUpperCase()}
                    </div>
                    <div style={{
                      fontSize: 10, fontWeight: 700, letterSpacing: "0.1em", paddingTop: 2,
                      color: displayEntry === "DEBIT" ? "#818cf8" : "#34d399",
                    }}>
                      {displayEntry}
                    </div>
                    <div style={{
                      fontSize: 11, paddingTop: 2,
                      color: r.confidence === "High" ? "#4ade80" : r.confidence === "Medium" ? "#fbbf24" : "#f87171",
                    }}>
                      {r.confidence === "High" ? "●●●" : r.confidence === "Medium" ? "●●○" : "●○○"}
                    </div>
                  </div>

                  {/* ── inline review panel ── */}
                  {isExpanded && (
                    <div style={{
                      background: "#0a0f16", borderTop: "1px solid #1e2a3a",
                      padding: "16px 18px", display: "flex", flexDirection: "column", gap: 12,
                    }}>
                      <div style={{ fontSize: 9, color: "#f59e0b", letterSpacing: "0.12em" }}>
                        REVIEW — OVERRIDE AI CATEGORIZATION
                      </div>
                      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
                        {/* account override */}
                        <div style={{ flex: 2, minWidth: 200 }}>
                          <div style={{ fontSize: 9, color: "#4a5568", letterSpacing: "0.1em", marginBottom: 5 }}>ACCOUNT NAME</div>
                          <select
                            style={{ ...S.inputField, cursor: "pointer" }}
                            value={ov.account_name || r.account_name}
                            onChange={e => setOverride(i, "account_name", e.target.value)}
                            onClick={e => e.stopPropagation()}
                          >
                            {QBO_ACCOUNTS.map(group => (
                              <optgroup key={group.group} label={group.group}>
                                {group.accounts.map(acct => (
                                  <option key={acct} value={acct}>{acct}</option>
                                ))}
                              </optgroup>
                            ))}
                          </select>
                        </div>

                        {/* entry side toggle */}
                        <div style={{ flexShrink: 0 }}>
                          <div style={{ fontSize: 9, color: "#4a5568", letterSpacing: "0.1em", marginBottom: 5 }}>ENTRY SIDE</div>
                          <div style={{ display: "flex", gap: 0 }}>
                            {["DEBIT", "CREDIT"].map(side => (
                              <button
                                key={side}
                                onClick={e => { e.stopPropagation(); setOverride(i, "entry_side", side); }}
                                style={{
                                  padding: "8px 14px", border: "1px solid #1a2233",
                                  fontSize: 10, fontWeight: 700, letterSpacing: "0.08em",
                                  fontFamily: "inherit", cursor: "pointer",
                                  borderRadius: side === "DEBIT" ? "5px 0 0 5px" : "0 5px 5px 0",
                                  background: displayEntry === side ? (side === "DEBIT" ? "#1a1a2e" : "#0a1a14") : "#080b0f",
                                  color: displayEntry === side ? (side === "DEBIT" ? "#a5b4fc" : "#34d399") : "#374151",
                                  borderColor: displayEntry === side ? (side === "DEBIT" ? "#312e81" : "#064e3b") : "#1a2233",
                                }}
                              >{side}</button>
                            ))}
                          </div>
                        </div>

                        {/* reviewer note */}
                        <div style={{ flex: 3, minWidth: 200 }}>
                          <div style={{ fontSize: 9, color: "#4a5568", letterSpacing: "0.1em", marginBottom: 5 }}>REVIEWER NOTE</div>
                          <input
                            style={S.inputField}
                            placeholder="e.g. Confirmed duplicate — excluded from close"
                            value={ov.reviewer_note || ""}
                            onChange={e => setOverride(i, "reviewer_note", e.target.value)}
                            onClick={e => e.stopPropagation()}
                          />
                        </div>

                        {/* mark reviewed */}
                        <button
                          onClick={e => { e.stopPropagation(); markReviewed(i); }}
                          style={{
                            padding: "9px 18px", flexShrink: 0,
                            background: "linear-gradient(135deg, #34d399, #059669)",
                            color: "#080b0f", border: "none", borderRadius: 6,
                            fontSize: 11, fontWeight: 700, letterSpacing: "0.1em",
                            cursor: "pointer", fontFamily: "inherit",
                          }}
                        >✓ MARK REVIEWED</button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div style={{ marginTop: 24, fontSize: 9, color: "#161d28", textAlign: "center", letterSpacing: "0.08em" }}>
          AI-ASSISTED CATEGORIZATION IS NOT A SUBSTITUTE FOR PROFESSIONAL BOOKKEEPING REVIEW
        </div>
      </div>

      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&display=swap');
        * { box-sizing: border-box; margin: 0; padding: 0; }
        input::placeholder { color: #1e2a3a !important; }
        ::-webkit-scrollbar { width: 5px; }
        ::-webkit-scrollbar-track { background: #080b0f; }
        ::-webkit-scrollbar-thumb { background: #161d28; border-radius: 3px; }
      `}</style>
    </div>
  );
}
