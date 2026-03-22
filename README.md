# Ledger.AI — AI-Assisted Transaction Categorizer

A React-based bookkeeping tool that uses Claude AI to categorize financial transactions against a standard QuickBooks Online (QBO) chart of accounts. Built by a Certified Bookkeeper to solve a real workflow problem: getting a clean, reviewed first-pass categorization from a bank export before ever opening QBO.

---

## What It Does

1. **Upload or enter transactions** — drag and drop a CSV bank/QBO export, or enter transactions manually row by row
2. **AI categorization** — each transaction is mapped to a QBO-style account (name + number), assigned a debit/credit entry side, and scored for confidence
3. **Anomaly flagging** — duplicates, owner draws, capital purchases, and unusual entries are automatically flagged for human review
4. **Inline review mode** — flagged transactions expand an override panel where you correct the account, flip the entry side, and add a reviewer note
5. **Export** — reviewed output exports as CSV with both the AI's original categorization and your manual overrides in separate columns, creating a full audit trail

---

## Why This Exists

AI tools that touch bookkeeping are usually built by developers who don't know double-entry accounting. This one was built the other way around.

The categorization logic is grounded in actual QBO workflows — account number ranges follow the standard 1000s/2000s/3000s/4000s/5000s/6000s structure, debit/credit assignments reflect the business's perspective (not the bank's), and the flag logic targets the specific entries that cause problems in a real monthly close: duplicates, owner activity, and judgment-call asset vs. expense decisions.

The tool is designed as a **speed layer, not a replacement** for bookkeeper review. The reviewer override and audit trail columns exist precisely because AI categorization should be checked, not trusted blindly.

---

## Features

- **CSV auto-detection** — scans column headers against known aliases from QBO, Chase, Bank of America, Wells Fargo, and other common export formats. Prompts a column mapper UI when headers are non-standard, with a live 3-row data preview
- **Structured input** — separate description and amount fields per transaction eliminate parsing ambiguity before the API call
- **QBO chart of accounts** — account names and numbers follow standard QBO conventions across all six account type categories
- **Confidence scoring** — High / Medium / Low per transaction, surfaced in the results and factored into the summary bar
- **Review workflow** — flagged rows are clickable; the override panel includes a grouped account dropdown (full QBO COA), a DEBIT/CREDIT toggle, and a free-text reviewer note field
- **Audit trail export** — CSV output includes AI suggestion, manual override, confidence, flag status, AI note, and reviewer note as separate columns
- **Truncation recovery** — if the API response is cut short, the parser recovers all complete transaction objects rather than failing the entire batch

---

## Tech Stack

| Layer | Choice |
|---|---|
| Framework | React (single JSX file, no build step required) |
| AI | Anthropic Claude API (`claude-sonnet-4-20250514`) |
| Styling | Inline styles with CSS variables, DM Mono font |
| CSV parsing | Custom parser — no external dependencies |
| Export | Clipboard API (CSV string) |

No backend. No database. The API key is handled by the Claude.ai artifacts environment. To run this outside of Claude.ai, you'll need to add your own Anthropic API key handling — see the **Running Locally** section below.

---

## Running Locally

### Prerequisites
- Node.js 18+
- An [Anthropic API key](https://console.anthropic.com/)

### Setup

```bash
# Clone the repo
git clone https://github.com/DBBookkeeping-gif/ledger-ai.git
cd ledger-ai

# Install dependencies
npm install

# Add your API key
echo "VITE_ANTHROPIC_API_KEY=your_key_here" > .env
```

### API Key Note

The component calls the Anthropic API directly from the client. For a production deployment you'd want a lightweight backend proxy to keep your key server-side. For local use or private demos, setting the key in an `.env` file and exposing it via `import.meta.env.VITE_ANTHROPIC_API_KEY` is fine — just don't commit the `.env` file.

Update the fetch call in `ai-bookkeeper.jsx`:

```javascript
headers: {
  "Content-Type": "application/json",
  "x-api-key": import.meta.env.VITE_ANTHROPIC_API_KEY,
  "anthropic-version": "2023-06-01",
  "anthropic-dangerous-direct-browser-access": "true",
},
```

### Run

```bash
npm run dev
```

---

## CSV Format

The tool auto-detects description and amount columns by scanning headers against common aliases:

| Field | Recognized header names |
|---|---|
| Description | `description`, `memo`, `name`, `payee`, `transaction`, `details`, `narrative`, `merchant` |
| Amount | `amount`, `debit`, `credit`, `transaction amount`, `amt`, `value` |

If your export uses different headers, the column mapper UI will appear with a live data preview to help you select the right columns manually.

**Example input CSV:**
```
Date,Description,Amount,Type
2024-01-03,Office Depot supplies,47.23,Expense
2024-01-07,Client payment - Riverside LLC,2400.00,Income
2024-01-15,ADP Payroll - Jane Smith,2200.00,Expense
```

---

## Accounting Logic

**Account number ranges (QBO standard):**
- `1000s` — Assets
- `2000s` — Liabilities
- `3000s` — Equity
- `4000s` — Revenue
- `5000s` — Cost of Goods Sold
- `6000–8000s` — Expenses

**Debit/credit assignments** follow the business entity perspective, not the bank statement perspective:
- Expense paid → DEBIT to expense account (cash/AP is the credit side)
- Revenue received → CREDIT to revenue account (cash/AR is the debit side)
- This matches how entries are posted in QBO

**Flag triggers:**
- Duplicate amounts from the same payee in the same batch
- Owner draw / owner distribution transactions
- Capital purchases that may require depreciation treatment rather than direct expensing
- Transactions where the description is ambiguous enough to warrant bookkeeper judgment

---

## Roadmap

- [ ] Batch chunking for large CSVs (100+ rows processed in sequential chunks)
- [ ] QBO OAuth integration — pull transactions directly from a client's books
- [ ] Journal entry export in QBO import format
- [ ] Per-client chart of accounts customization
- [ ] Local storage persistence for review sessions

---

## Disclaimer

AI-assisted categorization is not a substitute for professional bookkeeping review. This tool is designed to assist credentialed bookkeepers, not replace them. Always verify AI-generated categorizations before posting entries to a client's books.

---

## Author

Built by **Dakota** — Certified Bookkeeper | QBO ProAdvisor | Payroll Specialist  
Currently pursuing a B.S. in Accounting & Data Analytics at Liberty University.

Open to freelance bookkeeping engagements. [Connect on Upwork](#) <https://www.upwork.com/freelancers/~010350701b466bbe42
>
