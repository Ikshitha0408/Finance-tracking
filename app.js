const CATEGORY_OPTIONS = {
  expense: ["Food", "Transport", "Shopping", "Bills", "Health", "Entertainment", "Education", "Other"],
  income: ["Salary", "Freelance", "Business", "Investment", "Bonus", "Other"]
};

const currencyFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2
});

const appState = {
  currentUser: null,
  editingTransactionId: null,
  adminOverview: null
};

bindEvents();
setTodayDate();
renderCategoryOptions();
restoreSession();

function bindEvents() {
  document.querySelectorAll("[data-auth-tab]").forEach((button) => {
    button.addEventListener("click", () => switchAuthTab(button.dataset.authTab));
  });

  document.getElementById("registerForm").addEventListener("submit", handleRegister);
  document.getElementById("loginForm").addEventListener("submit", handleLogin);
  document.getElementById("logoutButton").addEventListener("click", handleLogout);
  document.getElementById("transactionForm").addEventListener("submit", handleTransactionSubmit);
  document.getElementById("budgetForm").addEventListener("submit", handleBudgetSubmit);
  document.getElementById("profileForm").addEventListener("submit", handleProfileSubmit);
  document.getElementById("seedDataButton").addEventListener("click", handleSeedData);
  document.getElementById("adminPortalButton").addEventListener("click", openAdminPortal);
  document.getElementById("printReportButton").addEventListener("click", printMonthlyReport);
  document.getElementById("transactionType").addEventListener("change", renderCategoryOptions);
}

function switchAuthTab(tab) {
  document.querySelectorAll(".tab-button").forEach((button) => {
    button.classList.toggle("active", button.dataset.authTab === tab);
  });

  document.getElementById("loginForm").classList.toggle("active", tab === "login");
  document.getElementById("registerForm").classList.toggle("active", tab === "register");
  setAuthMessage("");
}

async function handleRegister(event) {
  event.preventDefault();

  const payload = {
    name: document.getElementById("registerName").value.trim(),
    email: document.getElementById("registerEmail").value.trim().toLowerCase(),
    password: document.getElementById("registerPassword").value.trim()
  };

  const response = await apiRequest("/api/register", {
    method: "POST",
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    setAuthMessage(response.error || "Registration failed.");
    return;
  }

  setAuthMessage("Registration successful. You can now log in.");
  document.getElementById("registerForm").reset();
  switchAuthTab("login");
}

async function handleLogin(event) {
  event.preventDefault();

  const payload = {
    email: document.getElementById("loginEmail").value.trim().toLowerCase(),
    password: document.getElementById("loginPassword").value.trim()
  };

  const response = await apiRequest("/api/login", {
    method: "POST",
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    setAuthMessage(response.error || "Invalid email or password.");
    return;
  }

  document.getElementById("loginForm").reset();
  await loadDashboard();
}

async function restoreSession() {
  const response = await apiRequest("/api/session");
  if (response.ok) {
    appState.currentUser = response.data.user;
    showDashboard();
    await renderDashboard();
  }
}

async function loadDashboard() {
  const response = await apiRequest("/api/session");
  if (!response.ok) {
    setAuthMessage(response.error || "Unable to load your account.");
    return;
  }

  appState.currentUser = response.data.user;
  showDashboard();
  await renderDashboard();
  setAuthMessage("");
}

async function handleLogout() {
  await apiRequest("/api/logout", { method: "POST" });
  appState.currentUser = null;
  appState.editingTransactionId = null;
  appState.adminOverview = null;
  document.getElementById("landingView").classList.remove("hidden");
  document.getElementById("dashboardView").classList.add("hidden");
}

async function handleTransactionSubmit(event) {
  event.preventDefault();

  const payload = {
    type: document.getElementById("transactionType").value,
    title: document.getElementById("transactionTitle").value.trim(),
    amount: Number(document.getElementById("transactionAmount").value),
    category: document.getElementById("transactionCategory").value,
    date: document.getElementById("transactionDate").value,
    receiptName: document.getElementById("transactionReceipt").files[0]?.name || ""
  };

  const isEditing = Boolean(appState.editingTransactionId);
  const path = isEditing ? `/api/transactions/${appState.editingTransactionId}` : "/api/transactions";
  const response = await apiRequest(path, {
    method: isEditing ? "PUT" : "POST",
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    alert(response.error || "Could not save transaction.");
    return;
  }

  appState.currentUser = response.data.user;
  appState.editingTransactionId = null;
  event.target.reset();
  setTodayDate();
  renderCategoryOptions();
  await renderDashboard();
}

async function handleBudgetSubmit(event) {
  event.preventDefault();

  const response = await apiRequest("/api/budget", {
    method: "PUT",
    body: JSON.stringify({
      budget: Number(document.getElementById("budgetAmount").value) || 0
    })
  });

  if (!response.ok) {
    alert(response.error || "Could not update budget.");
    return;
  }

  appState.currentUser = response.data.user;
  await renderDashboard();
  event.target.reset();
}

async function handleSeedData() {
  const response = await apiRequest("/api/seed", { method: "POST" });
  if (!response.ok) {
    alert(response.error || "Could not load sample data.");
    return;
  }

  appState.currentUser = response.data.user;
  await renderDashboard();
}

async function handleProfileSubmit(event) {
  event.preventDefault();

  const payload = {
    name: document.getElementById("profileName").value.trim(),
    email: document.getElementById("profileEmail").value.trim().toLowerCase(),
    password: document.getElementById("profilePassword").value.trim()
  };

  const response = await apiRequest("/api/profile", {
    method: "PUT",
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    document.getElementById("profileMessage").textContent = response.error || "Could not update profile.";
    return;
  }

  appState.currentUser = response.data.user;
  document.getElementById("profilePassword").value = "";
  document.getElementById("profileMessage").textContent = "Profile updated successfully.";
  await renderDashboard();
}

async function renderDashboard() {
  if (!appState.currentUser) {
    return;
  }

  const { income, expenses, balance, budgetUsage } = calculateSummary(
    appState.currentUser.transactions,
    appState.currentUser.budget
  );

  document.getElementById("welcomeText").textContent = `Hello, ${appState.currentUser.name}`;
  document.getElementById("subWelcome").textContent =
    `You are signed in as ${appState.currentUser.role}. You have ${appState.currentUser.transactions.length} recorded transactions.`;
  document.getElementById("profileBadge").textContent = appState.currentUser.role;
  document.getElementById("adminPortalButton").classList.toggle("hidden", appState.currentUser.role !== "admin");
  document.getElementById("profileName").value = appState.currentUser.name;
  document.getElementById("profileEmail").value = appState.currentUser.email;
  document.getElementById("incomeStat").textContent = currencyFormatter.format(income);
  document.getElementById("expenseStat").textContent = currencyFormatter.format(expenses);
  document.getElementById("balanceStat").textContent = currencyFormatter.format(balance);
  document.getElementById("budgetUsageStat").textContent = `${budgetUsage}%`;

  renderBudgetBlock(expenses, appState.currentUser.budget);
  renderChart(appState.currentUser.transactions);
  renderInsights(income, expenses, balance, appState.currentUser.budget, appState.currentUser.transactions);
  renderTransactions(appState.currentUser.transactions);
  renderAuditLogs(appState.currentUser.auditLogs || []);
}

function renderBudgetBlock(expenses, budget) {
  const progress = budget > 0 ? Math.min(Math.round((expenses / budget) * 100), 100) : 0;
  document.getElementById("budgetProgressBar").style.width = `${progress}%`;
  document.getElementById("budgetProgressLabel").textContent = `${progress}%`;

  let message = "Set a monthly budget to receive spending alerts.";
  if (budget > 0 && expenses <= budget) {
    message = `You are within budget with ${currencyFormatter.format(budget - expenses)} remaining this month.`;
  } else if (budget > 0 && expenses > budget) {
    message = `Budget exceeded by ${currencyFormatter.format(expenses - budget)}. Review discretionary spending.`;
  }

  document.getElementById("budgetMessage").textContent = message;
}

function renderChart(transactions) {
  const chartBars = document.getElementById("chartBars");
  const expenseTotals = {};

  transactions
    .filter((item) => item.type === "expense")
    .forEach((item) => {
      expenseTotals[item.category] = (expenseTotals[item.category] || 0) + item.amount;
    });

  const rows = Object.entries(expenseTotals).sort((a, b) => b[1] - a[1]);
  if (rows.length === 0) {
    chartBars.innerHTML = `<p class="empty-state">Add expense records to see category analytics.</p>`;
    return;
  }

  const maxValue = rows[0][1];
  chartBars.innerHTML = rows
    .map(([label, value]) => {
      const width = Math.max(10, Math.round((value / maxValue) * 100));
      return `
        <div class="chart-row">
          <div class="chart-label">
            <span>${label}</span>
            <span>${currencyFormatter.format(value)}</span>
          </div>
          <div class="chart-track">
            <div class="chart-fill" style="width: ${width}%"></div>
          </div>
        </div>
      `;
    })
    .join("");
}

function renderInsights(income, expenses, balance, budget, transactions) {
  const insightsList = document.getElementById("insightsList");
  const expenseTransactions = [...transactions].filter((item) => item.type === "expense");
  const topExpense = expenseTransactions.sort((a, b) => b.amount - a.amount)[0];
  const savingsRate = income > 0 ? Math.round((balance / income) * 100) : 0;
  const insights = [];

  insights.push({
    title: "Spending summary",
    body: `You have spent ${currencyFormatter.format(expenses)} against an income of ${currencyFormatter.format(income)}.`
  });

  if (budget > 0) {
    insights.push({
      title: "Budget recommendation",
      body:
        expenses > budget
          ? "Your expenses have crossed the set budget. Consider reducing shopping, transport, or entertainment costs."
          : "Your spending is inside the current budget. Maintain this pace to preserve your monthly savings target."
    });
  }

  if (topExpense) {
    insights.push({
      title: "Highest expense area",
      body: `${topExpense.category} is currently led by "${topExpense.title}" at ${currencyFormatter.format(topExpense.amount)}.`
    });
  }

  insights.push({
    title: "Savings insight",
    body:
      savingsRate >= 20
        ? `Your estimated savings rate is ${savingsRate}%. This is a healthy buffer for future planning.`
        : `Your estimated savings rate is ${savingsRate}%. Try keeping at least 20% of income as savings when possible.`
  });

  insightsList.innerHTML = insights
    .map(
      (insight) => `
        <article class="insight-item">
          <strong>${insight.title}</strong>
          <span>${insight.body}</span>
        </article>
      `
    )
    .join("");
}

function renderTransactions(transactions) {
  const list = document.getElementById("transactionList");

  if (transactions.length === 0) {
    list.innerHTML = `<p class="empty-state">No transactions yet. Add your first income or expense entry.</p>`;
    return;
  }

  list.innerHTML = [...transactions]
    .sort((a, b) => new Date(b.date) - new Date(a.date))
    .map(
      (transaction) => `
        <article class="transaction-item">
          <div class="transaction-main">
            <strong>${transaction.title}</strong>
            <div class="transaction-meta">${transaction.category} • ${transaction.date} • ${transaction.type}${transaction.receiptName ? ` • receipt: ${transaction.receiptName}` : ""}</div>
          </div>
          <div class="transaction-actions">
            <div class="transaction-amount ${transaction.type}">
              ${transaction.type === "expense" ? "-" : "+"}${currencyFormatter.format(transaction.amount)}
            </div>
            <button class="ghost-button" onclick="editTransaction('${transaction.id}')">Edit</button>
            <button class="ghost-button" onclick="deleteTransaction('${transaction.id}')">Delete</button>
          </div>
        </article>
      `
    )
    .join("");
}

function renderAuditLogs(logs) {
  const list = document.getElementById("auditList");
  if (!logs.length) {
    list.innerHTML = `<p class="empty-state">No audit activity yet.</p>`;
    return;
  }

  list.innerHTML = logs
    .slice(0, 8)
    .map(
      (log) => `
        <article class="audit-item">
          <strong>${log.action}</strong>
          <div class="transaction-meta">${log.time}</div>
        </article>
      `
    )
    .join("");
}

function editTransaction(transactionId) {
  const transaction = appState.currentUser?.transactions.find((item) => item.id === transactionId);
  if (!transaction) {
    return;
  }

  appState.editingTransactionId = transaction.id;
  document.getElementById("transactionType").value = transaction.type;
  renderCategoryOptions();
  document.getElementById("transactionTitle").value = transaction.title;
  document.getElementById("transactionAmount").value = transaction.amount;
  document.getElementById("transactionCategory").value = transaction.category;
  document.getElementById("transactionDate").value = transaction.date;
}

async function deleteTransaction(transactionId) {
  const response = await apiRequest(`/api/transactions/${transactionId}`, { method: "DELETE" });
  if (!response.ok) {
    alert(response.error || "Could not delete transaction.");
    return;
  }

  appState.currentUser = response.data.user;
  await renderDashboard();
}

function openAdminPortal() {
  window.location.href = "/admin.html";
}

function printMonthlyReport() {
  if (!appState.currentUser) {
    return;
  }

  const monthKey = new Date().toISOString().slice(0, 7);
  const monthlyTransactions = appState.currentUser.transactions.filter((item) => item.date.startsWith(monthKey));
  const monthlyIncome = monthlyTransactions.filter((item) => item.type === "income").reduce((sum, item) => sum + item.amount, 0);
  const monthlyExpenses = monthlyTransactions.filter((item) => item.type === "expense").reduce((sum, item) => sum + item.amount, 0);
  const monthlyBalance = monthlyIncome - monthlyExpenses;
  const reportWindow = window.open("", "_blank", "width=900,height=700");

  if (!reportWindow) {
    return;
  }

  reportWindow.document.write(`
    <html>
      <head>
        <title>Monthly Finance Report</title>
        <style>
          body { font-family: Arial, sans-serif; padding: 24px; color: #1f2430; }
          h1, h2 { margin-bottom: 8px; }
          .meta, .row { margin-bottom: 14px; }
          table { width: 100%; border-collapse: collapse; margin-top: 18px; }
          th, td { border: 1px solid #ddd; padding: 10px; text-align: left; }
          th { background: #f3ecdf; }
        </style>
      </head>
      <body>
        <h1>Easy Finance Monthly Report</h1>
        <div class="meta">User: ${appState.currentUser.name} (${appState.currentUser.email})</div>
        <div class="meta">Month: ${monthKey}</div>
        <div class="row">Income: ${currencyFormatter.format(monthlyIncome)}</div>
        <div class="row">Expenses: ${currencyFormatter.format(monthlyExpenses)}</div>
        <div class="row">Balance: ${currencyFormatter.format(monthlyBalance)}</div>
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
            ${monthlyTransactions.map((item) => `
              <tr>
                <td>${item.title}</td>
                <td>${item.type}</td>
                <td>${item.category}</td>
                <td>${currencyFormatter.format(item.amount)}</td>
                <td>${item.date}</td>
                <td>${item.receiptName || "-"}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </body>
    </html>
  `);
  reportWindow.document.close();
  reportWindow.focus();
  reportWindow.print();
}

function renderCategoryOptions() {
  const type = document.getElementById("transactionType").value;
  const select = document.getElementById("transactionCategory");
  select.innerHTML = CATEGORY_OPTIONS[type]
    .map((category) => `<option value="${category}">${category}</option>`)
    .join("");
}

function calculateSummary(transactions, budget) {
  const income = transactions.filter((item) => item.type === "income").reduce((sum, item) => sum + item.amount, 0);
  const expenses = transactions.filter((item) => item.type === "expense").reduce((sum, item) => sum + item.amount, 0);
  const balance = income - expenses;
  const budgetUsage = budget > 0 ? Math.round((expenses / budget) * 100) : 0;
  return { income, expenses, balance, budgetUsage };
}

function showDashboard() {
  document.getElementById("landingView").classList.add("hidden");
  document.getElementById("dashboardView").classList.remove("hidden");
}

function setAuthMessage(message) {
  document.getElementById("authMessage").textContent = message;
}

function setTodayDate() {
  document.getElementById("transactionDate").value = new Date().toISOString().split("T")[0];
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

window.editTransaction = editTransaction;
window.deleteTransaction = deleteTransaction;
