import { useEffect, useMemo, useState } from "react";
import { Brain, Calendar, CreditCard, LogOut, Receipt, Wallet } from "lucide-react";
import { Area, AreaChart, ResponsiveContainer, Tooltip } from "recharts";

const currencyFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2
});

const categoryOptions = {
  expense: ["Food", "Transport", "Shopping", "Bills", "Health", "Entertainment", "Education", "Other"],
  income: ["Salary", "Freelance", "Business", "Investment", "Bonus", "Other"]
};

function App() {
  const [authTab, setAuthTab] = useState("login");
  const [user, setUser] = useState(null);
  const [authMessage, setAuthMessage] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [loginForm, setLoginForm] = useState({ email: "", password: "" });
  const [registerForm, setRegisterForm] = useState({ name: "", email: "", password: "" });
  const [profileForm, setProfileForm] = useState({ name: "", email: "", password: "" });
  const [budgetValue, setBudgetValue] = useState("");
  const [receiptName, setReceiptName] = useState("");
  const [receiptScanMessage, setReceiptScanMessage] = useState("");
  const [isScanningReceipt, setIsScanningReceipt] = useState(false);
  const [statementFileName, setStatementFileName] = useState("");
  const [statementScanMessage, setStatementScanMessage] = useState("");
  const [statementTransactions, setStatementTransactions] = useState([]);
  const [statementAiModel, setStatementAiModel] = useState("");
  const [isScanningStatement, setIsScanningStatement] = useState(false);
  const [isImportingStatement, setIsImportingStatement] = useState(false);
  const [editingTransactionId, setEditingTransactionId] = useState(null);
  const [insights, setInsights] = useState([]);
  const [aiProvider, setAiProvider] = useState("local-fallback");
  const [aiReason, setAiReason] = useState("Not checked yet.");
  const [transactionForm, setTransactionForm] = useState({
    type: "expense",
    title: "",
    amount: "",
    category: categoryOptions.expense[0],
    date: new Date().toISOString().split("T")[0]
  });

  useEffect(() => {
    restoreSession();
  }, []);

  useEffect(() => {
    if (user) {
      loadAiInsights();
    }
  }, [user?.id, user?.transactions?.length, user?.budget]);

  async function restoreSession() {
    setLoading(true);
    const response = await apiRequest("/api/session");
    if (response.ok) {
      syncUserState(response.data.user);
    }
    setLoading(false);
  }

  function syncUserState(nextUser) {
    setUser(nextUser);
    setProfileForm({
      name: nextUser.name,
      email: nextUser.email,
      password: ""
    });
    setBudgetValue(nextUser.budget ? String(nextUser.budget) : "");
  }

  async function loadAiInsights() {
    const response = await apiRequest("/api/ai-insights");
    if (response.ok) {
      setInsights(response.data.insights || []);
      setAiProvider(response.data.provider || "local-fallback");
      setAiReason(response.data.reason || "Status not available.");
    }
  }

  async function handleLogin(event) {
    event.preventDefault();
    const response = await apiRequest("/api/login", {
      method: "POST",
      body: JSON.stringify(loginForm)
    });

    if (!response.ok) {
      setAuthMessage(response.error || "Login failed.");
      return;
    }

    const session = await apiRequest("/api/session");
    if (session.ok) {
      syncUserState(session.data.user);
      setAuthMessage("");
      setLoginForm({ email: "", password: "" });
    }
  }

  async function handleRegister(event) {
    event.preventDefault();
    const response = await apiRequest("/api/register", {
      method: "POST",
      body: JSON.stringify(registerForm)
    });

    if (!response.ok) {
      setAuthMessage(response.error || "Registration failed.");
      return;
    }

    setAuthMessage("Account created successfully. Please login.");
    setAuthTab("login");
    setRegisterForm({ name: "", email: "", password: "" });
  }

  async function handleLogout() {
    await apiRequest("/api/logout", { method: "POST" });
    setUser(null);
    setStatusMessage("");
  }

  async function handleAddTransaction(event) {
    event.preventDefault();
    const isEditing = Boolean(editingTransactionId);
    const response = await apiRequest(isEditing ? `/api/transactions/${editingTransactionId}` : "/api/transactions", {
      method: isEditing ? "PUT" : "POST",
      body: JSON.stringify({
        ...transactionForm,
        amount: Number(transactionForm.amount),
        receiptName
      })
    });

    if (!response.ok) {
      setStatusMessage(response.error || "Could not save transaction.");
      return;
    }

    syncUserState(response.data.user);
    setStatusMessage(isEditing ? "Transaction updated successfully." : "Transaction added successfully.");
    resetTransactionForm();
  }

  function resetTransactionForm() {
    setEditingTransactionId(null);
    setReceiptName("");
    setReceiptScanMessage("");
    setTransactionForm({
      type: "expense",
      title: "",
      amount: "",
      category: categoryOptions.expense[0],
      date: new Date().toISOString().split("T")[0]
    });
  }

  async function handleReceiptSelected(file) {
    if (!file) {
      setReceiptName("");
      setReceiptScanMessage("");
      return;
    }

    setReceiptName(file.name);
    setIsScanningReceipt(true);
    setReceiptScanMessage("Scanning receipt and filling transaction details...");
    try {
      const base64Data = await readFileAsBase64(file);
      const response = await apiRequest("/api/receipt-scan", {
        method: "POST",
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          base64Data
        })
      });

      if (!response.ok) {
        setReceiptScanMessage(response.error || "Receipt scan failed. You can still enter the details manually.");
        return;
      }

      const scan = response.data;
      const nextType = scan.type === "income" ? "income" : "expense";
      const nextCategoryOptions = categoryOptions[nextType];
      setTransactionForm((current) => ({
        ...current,
        type: nextType,
        title: scan.title || current.title,
        amount: scan.amount ? String(scan.amount) : current.amount,
        date: scan.date || current.date,
        category: nextCategoryOptions.includes(scan.category) ? scan.category : nextCategoryOptions[0]
      }));
      setReceiptName(scan.receiptName || file.name);
      setReceiptScanMessage("Receipt scanned successfully. You can still edit the details before saving.");
      setStatusMessage("");
    } catch (error) {
      setReceiptScanMessage(error.message || "Receipt scan failed. You can still enter the details manually.");
    } finally {
      setIsScanningReceipt(false);
    }
  }

  async function handleStatementSelected(file) {
    if (!file) {
      setStatementFileName("");
      setStatementTransactions([]);
      setStatementScanMessage("");
      setStatementAiModel("");
      return;
    }

    setStatementFileName(file.name);
    setIsScanningStatement(true);
    setStatementScanMessage("Scanning bank statement and extracting transaction rows...");

    try {
      const base64Data = await readFileAsBase64(file);
      const response = await apiRequest("/api/bank-statement-scan", {
        method: "POST",
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          base64Data
        })
      });

      if (!response.ok) {
        setStatementTransactions([]);
        setStatementAiModel("");
        setStatementScanMessage(response.error || "Bank statement scan failed.");
        return;
      }

      setStatementTransactions(response.data.transactions || []);
      setStatementAiModel(response.data.aiModel || "");
      setStatementScanMessage(`Found ${response.data.transactions?.length || 0} transaction rows ready to import.`);
      setStatusMessage("");
    } catch (error) {
      setStatementTransactions([]);
      setStatementAiModel("");
      setStatementScanMessage(error.message || "Bank statement scan failed.");
    } finally {
      setIsScanningStatement(false);
    }
  }

  async function handleStatementImport() {
    if (!statementTransactions.length) {
      setStatementScanMessage("Scan a bank statement first before importing.");
      return;
    }

    setIsImportingStatement(true);
    const response = await apiRequest("/api/bank-statement-import", {
      method: "POST",
      body: JSON.stringify({
        fileName: statementFileName,
        transactions: statementTransactions
      })
    });
    setIsImportingStatement(false);

    if (!response.ok) {
      setStatementScanMessage(response.error || "Could not import bank statement transactions.");
      return;
    }

    syncUserState(response.data.user);
    setStatusMessage(`${response.data.importedCount || statementTransactions.length} bank statement transactions imported successfully.`);
    setStatementTransactions([]);
    setStatementFileName("");
    setStatementAiModel("");
    setStatementScanMessage("Bank statement imported successfully.");
  }

  async function handleBudgetSave(event) {
    event.preventDefault();
    const response = await apiRequest("/api/budget", {
      method: "PUT",
      body: JSON.stringify({ budget: Number(budgetValue) || 0 })
    });

    if (!response.ok) {
      setStatusMessage(response.error || "Could not save budget.");
      return;
    }

    syncUserState(response.data.user);
    setStatusMessage("Budget updated successfully.");
  }

  async function handleProfileSave(event) {
    event.preventDefault();
    const response = await apiRequest("/api/profile", {
      method: "PUT",
      body: JSON.stringify(profileForm)
    });

    if (!response.ok) {
      setStatusMessage(response.error || "Could not save profile.");
      return;
    }

    syncUserState(response.data.user);
    setStatusMessage("Profile updated successfully.");
  }
//montly report
  function handlePrintMonthlyReport() {
    if (!user) {
      return;
    }

    const monthKey = new Date().toISOString().slice(0, 7);
    const monthlyTransactions = (user.transactions || []).filter((item) => item.date.startsWith(monthKey));
    const monthlyIncome = monthlyTransactions
      .filter((item) => item.type === "income")
      .reduce((sum, item) => sum + Number(item.amount), 0);
    const monthlyExpenses = monthlyTransactions
      .filter((item) => item.type === "expense")
      .reduce((sum, item) => sum + Number(item.amount), 0);
    const monthlyBalance = monthlyIncome - monthlyExpenses;
    const reportWindow = window.open("", "_blank", "width=900,height=700");

    if (!reportWindow) {
      setStatusMessage("Please allow pop-ups to open the monthly report.");
      return;
    }

    reportWindow.document.write(`
      <html>
        <head>
          <title>Easy Finance Monthly Report</title>
          <style>
            body { font-family: Arial, sans-serif; padding: 24px; color: #1f2937; }
            h1, h2 { margin-bottom: 8px; }
            .meta, .row { margin-bottom: 14px; }
            table { width: 100%; border-collapse: collapse; margin-top: 18px; }
            th, td { border: 1px solid #ddd6c8; padding: 10px; text-align: left; }
            th { background: #f8f3eb; }
          </style>
        </head>
        <body>
          <h1>Easy Finance Monthly Report</h1>
          <div class="meta">User: ${escapeHtml(user.name)} (${escapeHtml(user.email)})</div>
          <div class="meta">Month: ${monthKey}</div>
          <div class="row">Income: ${escapeHtml(currencyFormatter.format(monthlyIncome))}</div>
          <div class="row">Expenses: ${escapeHtml(currencyFormatter.format(monthlyExpenses))}</div>
          <div class="row">Balance: ${escapeHtml(currencyFormatter.format(monthlyBalance))}</div>
          <table>
            <thead>
              <tr>
                <th>Title</th>
                <th>Type</th>
                <th>Category</th>
                <th>Amount</th>
                <th>Date</th>
                <th>Receipt</th>
              </tr>
            </thead>
            <tbody>
              ${
                monthlyTransactions.length
                  ? monthlyTransactions.map((item) => `
                    <tr>
                      <td>${escapeHtml(item.title)}</td>
                      <td>${escapeHtml(item.type)}</td>
                      <td>${escapeHtml(item.category)}</td>
                      <td>${escapeHtml(currencyFormatter.format(Number(item.amount)))}</td>
                      <td>${escapeHtml(item.date)}</td>
                      <td>${escapeHtml(item.receiptName || "-")}</td>
                    </tr>
                  `).join("")
                  : `<tr><td colspan="6">No transactions found for this month.</td></tr>`
              }
            </tbody>
          </table>
        </body>
      </html>
    `);
    reportWindow.document.close();
    reportWindow.focus();
    reportWindow.print();
  }

  function handleTransactionEdit(transaction) {
    setEditingTransactionId(transaction.id);
    setReceiptName(transaction.receiptName || "");
    setReceiptScanMessage("Edit the values below and save to update this transaction.");
    setTransactionForm({
      type: transaction.type,
      title: transaction.title,
      amount: String(transaction.amount),
      category: transaction.category,
      date: transaction.date
    });
    setStatusMessage("");
  }

  async function handleTransactionDelete(transaction) {
    const confirmed = window.confirm(`Delete "${transaction.title}"?`);
    if (!confirmed) {
      return;
    }

    const response = await apiRequest(`/api/transactions/${transaction.id}`, {
      method: "DELETE"
    });

    if (!response.ok) {
      setStatusMessage(response.error || "Could not delete transaction.");
      return;
    }

    syncUserState(response.data.user);
    if (editingTransactionId === transaction.id) {
      resetTransactionForm();
    }
    setStatusMessage("Transaction deleted successfully.");
  }

  const summary = useMemo(() => buildSummary(user), [user]);
  const trendData = useMemo(() => buildTrendData(user?.transactions || []), [user]);
  if (loading) {
    return <CenteredMessage label="Loading Easy Finance..." />;
  }

  if (!user) {
    return (
      <AuthScreen
        authTab={authTab}
        setAuthTab={setAuthTab}
        loginForm={loginForm}
        setLoginForm={setLoginForm}
        registerForm={registerForm}
        setRegisterForm={setRegisterForm}
        handleLogin={handleLogin}
        handleRegister={handleRegister}
        authMessage={authMessage}
      />
    );
  }

  const budgetUsage = summary.budget > 0 ? Math.min(100, Math.round((summary.expenses / summary.budget) * 100)) : 0;

  return (
    <div className="min-h-screen bg-[#f4efe6] px-4 py-8 text-stone-800">
      <main className="mx-auto max-w-[1320px]">
        <section className="rounded-[32px] border border-stone-200 bg-[#fffaf2] px-6 py-7 shadow-sm">
          <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.28em] text-emerald-700">Finance Dashboard</p>
              <h1 className="mt-3 text-4xl font-semibold tracking-tight text-stone-900">Hello, {user.name.toLowerCase()}</h1>
              <p className="mt-3 text-sm text-stone-500">
                You are signed in as {user.role}. You have {user.transactions?.length || 0} recorded transactions.
              </p>
            </div>

            <div className="flex flex-wrap gap-3">
              <Pill tone="green">{user.role}</Pill>
              <PillButton onClick={handlePrintMonthlyReport}>Monthly report</PillButton>
              <button
                onClick={handleLogout}
                className="rounded-2xl bg-stone-200 px-5 py-3 text-sm font-semibold text-stone-800 transition hover:bg-stone-300"
              >
                Logout
              </button>
            </div>
          </div>
        </section>

        <section className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <StatCard title="Total Income" value={currencyFormatter.format(summary.income)} note="All recorded income" />
          <StatCard title="Total Expenses" value={currencyFormatter.format(summary.expenses)} note="All tracked expenses" />
          <StatCard title="Balance" value={currencyFormatter.format(summary.balance)} note="Income minus expenses" />
          <StatCard title="Budget Used" value={`${budgetUsage}%`} note="Monthly spending progress" />
        </section>

        <section className="mt-6 grid gap-6 xl:grid-cols-[1.9fr_0.9fr]">
          <Card>
            <SectionTitle eyebrow="Transaction Manager" title="Add income and expense records" />
            <form onSubmit={handleAddTransaction} className="mt-6 grid gap-4 md:grid-cols-3">
              <SelectField
                label="Type"
                value={transactionForm.type}
                options={[
                  { label: "Expense", value: "expense" },
                  { label: "Income", value: "income" }
                ]}
                onChange={(value) =>
                  setTransactionForm((current) => ({
                    ...current,
                    type: value,
                    category: categoryOptions[value][0]
                  }))
                }
              />
              <TextField
                label="Title"
                value={transactionForm.title}
                placeholder="Salary, Groceries..."
                onChange={(value) => setTransactionForm((current) => ({ ...current, title: value }))}
              />
              <TextField
                label="Amount"
                type="number"
                value={transactionForm.amount}
                placeholder="0.00"
                onChange={(value) => setTransactionForm((current) => ({ ...current, amount: value }))}
                hint={receiptName ? "Receipt uploads auto-fill this amount. You can still edit it if needed." : ""}
              />
              <SelectField
                label="Category"
                value={transactionForm.category}
                options={categoryOptions[transactionForm.type].map((item) => ({ label: item, value: item }))}
                onChange={(value) => setTransactionForm((current) => ({ ...current, category: value }))}
              />
              <TextField
                label="Date"
                type="date"
                value={transactionForm.date}
                onChange={(value) => setTransactionForm((current) => ({ ...current, date: value }))}
              />
              <FileField label="Receipt" inputId="receiptInput" value={receiptName} onChange={handleReceiptSelected} />
              <div className="md:col-span-3">
                {receiptScanMessage ? <p className="mb-3 text-sm text-stone-500">{receiptScanMessage}</p> : null}
                <div className="flex flex-wrap gap-3">
                  <button
                    disabled={isScanningReceipt}
                    className="rounded-2xl bg-emerald-800 px-7 py-3 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-emerald-500"
                  >
                    {isScanningReceipt ? "Scanning receipt..." : editingTransactionId ? "Update transaction" : "Save transaction"}
                  </button>
                  {editingTransactionId ? (
                    <button
                      type="button"
                      onClick={resetTransactionForm}
                      className="rounded-2xl bg-stone-200 px-6 py-3 text-sm font-semibold text-stone-800 transition hover:bg-stone-300"
                    >
                      Cancel edit
                    </button>
                  ) : null}
                </div>
              </div>
            </form>

            <div className="mt-8 border-t border-stone-200 pt-6">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <SectionTitle eyebrow="Bank Statement Scan" title="Import multiple transactions at once" />
                {statementAiModel ? (
                  <span className="inline-flex rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800">
                    Scanned with {statementAiModel}
                  </span>
                ) : null}
              </div>
              <div className="mt-5 grid gap-4 lg:grid-cols-[1.2fr_auto] lg:items-end">
                <FileField
                  label="Bank statement"
                  inputId="statementInput"
                  value={statementFileName}
                  onChange={handleStatementSelected}
                  hint="Upload a bank statement PDF, image, or transaction screenshot to extract multiple rows."
                />
                <button
                  type="button"
                  onClick={handleStatementImport}
                  disabled={!statementTransactions.length || isImportingStatement || isScanningStatement}
                  className="rounded-2xl bg-stone-900 px-6 py-3 text-sm font-semibold text-white transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:bg-stone-400"
                >
                  {isImportingStatement ? "Importing..." : "Import statement rows"}
                </button>
              </div>
              {statementScanMessage ? <p className="mt-4 text-sm text-stone-500">{statementScanMessage}</p> : null}
              <div className="mt-5 overflow-hidden rounded-2xl border border-stone-200">
                <table className="min-w-full divide-y divide-stone-200 text-left text-sm">
                  <thead className="bg-[#fbf7f1] text-stone-500">
                    <tr>
                      <th className="px-4 py-3 font-medium">Title</th>
                      <th className="px-4 py-3 font-medium">Type</th>
                      <th className="px-4 py-3 font-medium">Category</th>
                      <th className="px-4 py-3 font-medium">Date</th>
                      <th className="px-4 py-3 text-right font-medium">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-200 bg-white">
                    {statementTransactions.length ? (
                      statementTransactions.map((transaction, index) => (
                        <tr key={`${transaction.title}-${transaction.date}-${index}`}>
                          <td className="px-4 py-3 text-stone-900">{transaction.title}</td>
                          <td className="px-4 py-3 text-stone-600 capitalize">{transaction.type}</td>
                          <td className="px-4 py-3 text-stone-600">{transaction.category}</td>
                          <td className="px-4 py-3 text-stone-600">{transaction.date}</td>
                          <td className="px-4 py-3 text-right font-medium text-stone-900 [font-variant-numeric:tabular-nums]">
                            {currencyFormatter.format(Number(transaction.amount || 0))}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan="5" className="px-4 py-8 text-center text-stone-500">
                          No bank statement rows scanned yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </Card>

          <Card>
            <SectionTitle eyebrow="Budget Planner" title="Monthly budget limit" />
            <form onSubmit={handleBudgetSave} className="mt-6">
              <TextField
                label="Monthly budget"
                type="number"
                value={budgetValue}
                placeholder="Enter amount"
                onChange={setBudgetValue}
              />
              <button className="mt-4 w-full rounded-2xl bg-emerald-800 px-4 py-3 text-sm font-semibold text-white transition hover:bg-emerald-700">
                Set budget
              </button>
            </form>

            <div className="mt-6 flex items-center justify-between text-sm font-semibold text-stone-700">
              <span>Budget progress</span>
              <span>{budgetUsage}%</span>
            </div>
            <div className="mt-3 h-3 rounded-full bg-stone-200">
              <div className="h-3 rounded-full bg-stone-400" style={{ width: `${budgetUsage}%` }} />
            </div>
            <p className="mt-5 text-sm text-stone-500">
              {summary.budget > 0
                ? summary.expenses > summary.budget
                  ? "Budget exceeded. Review spending alerts."
                  : "You are within budget."
                : "Set a monthly budget to receive spending alerts."}
            </p>
          </Card>
        </section>

        <section className="mt-6 grid gap-6 lg:grid-cols-3">
          <Card>
            <SectionTitle eyebrow="Reports" title="Balance trend" />
            <div className="mt-6 h-56">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={trendData}>
                  <defs>
                    <linearGradient id="reportsFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#0f766e" stopOpacity={0.24} />
                      <stop offset="95%" stopColor="#0f766e" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <Tooltip
                    contentStyle={{
                      background: "#fffaf2",
                      border: "1px solid #e7dfd3",
                      borderRadius: 18,
                      color: "#44403c"
                    }}
                    formatter={(value) => currencyFormatter.format(value)}
                  />
                  <Area dataKey="balance" type="monotone" stroke="#0f766e" fill="url(#reportsFill)" strokeWidth={3} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </Card>

          <Card>
            <SectionTitle eyebrow="AI Insights" title="Smart financial recommendations" />
            <div className="mt-4">
              <span
                className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ${
                  aiProvider === "gemini" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
                }`}
              >
                AI Source: {aiProvider === "gemini" ? "Gemini" : "Local Fallback"}
              </span>
              <p className="mt-2 text-xs text-stone-500">{aiReason}</p>
            </div>
            <div className="mt-6 space-y-3">
              {insights.map((item) => (
                <div key={item.title} className="rounded-2xl border border-stone-200 bg-[#fffaf2] px-4 py-3">
                  <div className="font-medium text-stone-900">{item.title}</div>
                  <p className="mt-1 text-sm text-stone-600">{item.body}</p>
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <SectionTitle eyebrow="Profile Settings" title="Manage account details" />
            <form onSubmit={handleProfileSave} className="mt-6 space-y-4">
              <TextField
                label="Full name"
                value={profileForm.name}
                placeholder="Your full name"
                onChange={(value) => setProfileForm((current) => ({ ...current, name: value }))}
              />
              <TextField
                label="Email address"
                type="email"
                value={profileForm.email}
                placeholder="example@gmail.com"
                onChange={(value) => setProfileForm((current) => ({ ...current, email: value }))}
              />
              <TextField
                label="New password"
                type="password"
                value={profileForm.password}
                placeholder="Leave blank to keep current password"
                onChange={(value) => setProfileForm((current) => ({ ...current, password: value }))}
              />
              <button className="rounded-2xl bg-emerald-800 px-6 py-3 text-sm font-semibold text-white transition hover:bg-emerald-700">
                Save profile
              </button>
            </form>
          </Card>
        </section>

        <section className="mt-6 grid gap-6 xl:grid-cols-[1.35fr_0.95fr]">
          <Card>
            <SectionTitle eyebrow="Transactions" title="Recent records" />
            <div className="mt-6 overflow-hidden rounded-2xl border border-stone-200">
              <table className="min-w-full divide-y divide-stone-200 text-left text-sm">
                <thead className="bg-[#fbf7f1] text-stone-500">
                  <tr>
                    <th className="px-4 py-3 font-medium">Title</th>
                    <th className="px-4 py-3 font-medium">Category</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium">Date</th>
                    <th className="px-4 py-3 text-right font-medium">Amount</th>
                    <th className="px-4 py-3 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200 bg-white">
                  {user.transactions?.length ? (
                    user.transactions.map((transaction) => (
                      <tr key={transaction.id}>
                        <td className="px-4 py-4">
                          <div className="font-medium text-stone-900">{transaction.title}</div>
                          {transaction.receiptName ? <div className="text-xs text-stone-500">Receipt: {transaction.receiptName}</div> : null}
                        </td>
                        <td className="px-4 py-4 text-stone-600">{transaction.category}</td>
                        <td className="px-4 py-4">
                          <StatusBadge status={getTransactionStatus(transaction.date)} />
                        </td>
                        <td className="px-4 py-4 text-stone-600">{transaction.date}</td>
                        <td
                          className={`px-4 py-4 text-right font-medium [font-variant-numeric:tabular-nums] ${
                            transaction.type === "income" ? "text-emerald-700" : "text-stone-900"
                          }`}
                        >
                          {currencyFormatter.format(transaction.amount)}
                        </td>
                        <td className="px-4 py-4">
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => handleTransactionEdit(transaction)}
                              className="rounded-xl border border-stone-200 px-3 py-2 text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => handleTransactionDelete(transaction)}
                              className="rounded-xl border border-red-200 px-3 py-2 text-xs font-semibold text-red-700 transition hover:bg-red-50"
                            >
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan="6" className="px-4 py-10 text-center text-stone-500">
                        No transactions yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>

          <Card>
            <SectionTitle eyebrow="System Activities" title="Recent activity" />
            <div className="mt-6 space-y-3">
              {user.auditLogs?.length ? (
                user.auditLogs.map((log) => (
                  <div key={log.id} className="rounded-2xl border border-stone-200 bg-[#fffaf2] px-4 py-3">
                    <div className="font-medium text-stone-900">{log.action}</div>
                    <p className="mt-1 text-sm text-stone-500">{log.time}</p>
                  </div>
                ))
              ) : (
                <div className="rounded-2xl border border-stone-200 bg-[#fffaf2] px-4 py-3 text-sm text-stone-500">
                  No system activities yet.
                </div>
              )}
            </div>
          </Card>
        </section>

        {statusMessage ? (
          <div className="mt-6 rounded-[24px] border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
            {statusMessage}
          </div>
        ) : null}
      </main>
    </div>
  );
}

function AuthScreen({
  authTab,
  setAuthTab,
  loginForm,
  setLoginForm,
  registerForm,
  setRegisterForm,
  handleLogin,
  handleRegister,
  authMessage
}) {
  return (
    <div className="min-h-screen bg-[#f4efe6] px-4 py-10">
      <div className="mx-auto grid max-w-6xl gap-8 lg:grid-cols-[1.1fr_0.9fr]">
        <section className="rounded-[32px] border border-stone-200 bg-[#fffaf2] p-8 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-[0.28em] text-emerald-700">Easy Finance</p>
          <h1 className="mt-4 text-5xl font-semibold tracking-tight text-stone-900">Simple and easy personal finance workflow.</h1>
          <p className="mt-5 max-w-2xl text-lg leading-8 text-stone-600">
            Login, add transactions, set a monthly budget, review AI insights, and monitor system activities from a clean cream-and-white dashboard.
          </p>
          <div className="mt-8 grid gap-4 sm:grid-cols-3">
            <FeatureMiniCard icon={Wallet} title="Track income" />
            <FeatureMiniCard icon={Brain} title="AI insights" />
            <FeatureMiniCard icon={Calendar} title="Activities" />
          </div>
        </section>

        <section className="rounded-[32px] border border-stone-200 bg-white p-8 shadow-sm">
          <div className="flex rounded-2xl border border-stone-200 bg-[#f8f3eb] p-1">
            <button
              onClick={() => setAuthTab("login")}
              className={`flex-1 rounded-xl px-4 py-2.5 text-sm font-medium ${authTab === "login" ? "bg-white text-stone-900" : "text-stone-500"}`}
            >
              Login
            </button>
            <button
              onClick={() => setAuthTab("register")}
              className={`flex-1 rounded-xl px-4 py-2.5 text-sm font-medium ${authTab === "register" ? "bg-white text-stone-900" : "text-stone-500"}`}
            >
              Register
            </button>
          </div>

          {authTab === "login" ? (
            <form onSubmit={handleLogin} className="mt-6 space-y-4">
              <TextField
                label="Email"
                type="email"
                value={loginForm.email}
                placeholder="example@gmail.com"
                onChange={(value) => setLoginForm((current) => ({ ...current, email: value }))}
              />
              <TextField
                label="Password"
                type="password"
                value={loginForm.password}
                placeholder="Enter your password"
                onChange={(value) => setLoginForm((current) => ({ ...current, password: value }))}
              />
              <button className="w-full rounded-2xl bg-emerald-800 px-4 py-3 font-semibold text-white transition hover:bg-emerald-700">
                Login
              </button>
            </form>
          ) : (
            <form onSubmit={handleRegister} className="mt-6 space-y-4">
              <TextField
                label="Full name"
                value={registerForm.name}
                placeholder="Your full name"
                onChange={(value) => setRegisterForm((current) => ({ ...current, name: value }))}
              />
              <TextField
                label="Email"
                type="email"
                value={registerForm.email}
                placeholder="example@gmail.com"
                onChange={(value) => setRegisterForm((current) => ({ ...current, email: value }))}
              />
              <TextField
                label="Password"
                type="password"
                value={registerForm.password}
                placeholder="Create a password"
                onChange={(value) => setRegisterForm((current) => ({ ...current, password: value }))}
              />
              <button className="w-full rounded-2xl bg-emerald-800 px-4 py-3 font-semibold text-white transition hover:bg-emerald-700">
                Create account
              </button>
            </form>
          )}

          {authMessage ? <div className="mt-5 rounded-2xl bg-[#f8f3eb] px-4 py-3 text-sm text-stone-600">{authMessage}</div> : null}
        </section>
      </div>
    </div>
  );
}

function Card({ children }) {
  return <section className="rounded-[28px] border border-stone-200 bg-white p-6 shadow-sm">{children}</section>;
}

function SectionTitle({ eyebrow, title }) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-[0.25em] text-emerald-700">{eyebrow}</p>
      <h3 className="mt-3 text-xl font-semibold text-stone-900">{title}</h3>
    </div>
  );
}

function StatCard({ title, value, note }) {
  return (
    <section className="rounded-[28px] border border-stone-200 bg-white px-5 py-6 shadow-sm">
      <p className="text-sm text-stone-600">{title}</p>
      <div className="mt-4 text-4xl font-semibold tracking-tight text-stone-900 [font-variant-numeric:tabular-nums]">{value}</div>
      <p className="mt-2 text-sm text-stone-500">{note}</p>
    </section>
  );
}

function Pill({ children, tone = "green" }) {
  const styles = tone === "green" ? "bg-emerald-100 text-emerald-800" : "bg-stone-200 text-stone-800";
  return <div className={`rounded-full px-5 py-3 text-sm font-semibold capitalize ${styles}`}>{children}</div>;
}

function PillButton({ children, onClick }) {
  return (
    <button
      onClick={onClick}
      type="button"
      className="rounded-2xl bg-[#f7e6c7] px-5 py-3 text-sm font-semibold text-[#8b5d14] transition hover:bg-[#f2ddb8]"
    >
      {children}
    </button>
  );
}

function StatusBadge({ status }) {
  const style =
    status === "Completed"
      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
      : "border-amber-200 bg-amber-50 text-amber-700";

  return <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-medium ${style}`}>{status}</span>;
}

function TextField({ label, value, onChange, type = "text", placeholder = "", hint = "" }) {
  return (
    <label className="block">
      <span className="mb-2 block text-sm font-medium text-stone-700">{label}</span>
      <input
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        className="w-full rounded-2xl border border-stone-200 bg-[#fffdf9] px-4 py-3 text-stone-900 outline-none transition placeholder:text-stone-400 focus:border-stone-400"
      />
      {hint ? <span className="mt-2 block text-xs text-stone-500">{hint}</span> : null}
    </label>
  );
}

function SelectField({ label, value, onChange, options }) {
  return (
    <label className="block">
      <span className="mb-2 block text-sm font-medium text-stone-700">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="w-full rounded-2xl border border-stone-200 bg-[#fffdf9] px-4 py-3 text-stone-900 outline-none transition focus:border-stone-400"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function FileField({ label, value, onChange, inputId, hint = "" }) {
  return (
    <label className="block">
      <span className="mb-2 block text-sm font-medium text-stone-700">{label}</span>
      <div className="flex items-center gap-3 rounded-2xl border border-stone-200 bg-[#fffdf9] px-4 py-3 text-sm text-stone-600">
        <input
          type="file"
          className="hidden"
          id={inputId}
          accept="image/*,application/pdf"
          onChange={(event) => onChange(event.target.files?.[0] || null)}
        />
        <label htmlFor={inputId} className="cursor-pointer rounded-xl border border-stone-200 bg-white px-3 py-2 text-stone-700">
          Choose File
        </label>
        <span className="truncate">{value || "No file selected"}</span>
      </div>
      {hint ? <span className="mt-2 block text-xs text-stone-500">{hint}</span> : null}
    </label>
  );
}

function FeatureMiniCard({ icon: Icon, title }) {
  return (
    <div className="rounded-2xl border border-stone-200 bg-white px-4 py-4">
      <Icon className="h-5 w-5 text-stone-700" />
      <p className="mt-3 font-medium text-stone-900">{title}</p>
    </div>
  );
}

function CenteredMessage({ label }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f4efe6]">
      <div className="rounded-3xl border border-stone-200 bg-white px-6 py-5 text-stone-700 shadow-sm">{label}</div>
    </div>
  );
}

function buildSummary(user) {
  const transactions = user?.transactions || [];
  const income = transactions.filter((item) => item.type === "income").reduce((sum, item) => sum + Number(item.amount), 0);
  const expenses = transactions.filter((item) => item.type === "expense").reduce((sum, item) => sum + Number(item.amount), 0);
  const balance = income - expenses;

  return {
    income,
    expenses,
    balance,
    budget: Number(user?.budget || 0)
  };
}

function buildTrendData(transactions) {
  const today = new Date();
  const points = [];

  for (let offset = 6; offset >= 0; offset -= 1) {
    const date = new Date(today);
    date.setDate(today.getDate() - offset);
    const key = date.toISOString().split("T")[0];

    const income = transactions
      .filter((item) => item.type === "income" && item.date === key)
      .reduce((sum, item) => sum + Number(item.amount), 0);
    const expenses = transactions
      .filter((item) => item.type === "expense" && item.date === key)
      .reduce((sum, item) => sum + Number(item.amount), 0);

    points.push({
      day: date.toLocaleDateString("en-IN", { weekday: "short" }),
      balance: income - expenses
    });
  }

  return points;
}

function buildInsights(user, summary) {
  return [];
}

function getTransactionStatus(dateString) {
  const today = new Date().toISOString().split("T")[0];
  return dateString > today ? "Pending" : "Completed";
}

async function apiRequest(path, options = {}) {
  try {
    const response = await fetch(path, {
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {})
      },
      ...options
    });

    const data = await response.json();
    return {
      ok: response.ok,
      data,
      error: data.error
    };
  } catch (error) {
    return {
      ok: false,
      error: "Server connection failed."
    };
  }
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const base64Data = result.includes(",") ? result.split(",")[1] : result;
      resolve(base64Data);
    };
    reader.onerror = () => reject(new Error("Could not read the selected file."));
    reader.readAsDataURL(file);
  });
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export default App;
