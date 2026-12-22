const BASE_API = process.env.TEST_API_URL || "http://localhost:8008";
const BASE_WEB = process.env.TEST_WEB_URL || "http://localhost:5173";

const results = [];
const logResult = (name, ok, detail = "") => {
    results.push({ name, ok, detail });
    console.log(`${ok ? "✅ PASS" : "❌ FAIL"} | ${name}${detail ? ` — ${detail}` : ""}`);
};

const api = async (path, { method = "GET", cookie, payrollToken, body } = {}) => {
    const headers = { "Content-Type": "application/json" };
    if (cookie) headers.Cookie = cookie;
    if (payrollToken) headers["x-payroll-token"] = payrollToken;
    const res = await fetch(`${BASE_API}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    const setCookie = res.headers.get("set-cookie") || "";
    return { status: res.status, ok: res.ok, data, setCookie };
};

async function run() {
    console.log(`\n🚀 Running WorkAstra E2E Automated Tests against ${BASE_API}\n`);

    // 1. Health check
    const health = await api("/api/health");
    logResult("Backend Health Check", health.ok, `status=${health.status}`);

    // 2. Super Admin Login
    const login = await api("/api/user/login", {
        method: "POST",
        body: { email: process.env.TEST_EMAIL || "workastra@gmail.com", password: process.env.TEST_PASSWORD || "workastra" },
    });
    const tokenMatch = login.setCookie.match(/token=([^;]+)/);
    const cookie = tokenMatch ? `token=${tokenMatch[1]}` : "";
    logResult("Super Admin Login (Cookie JWT)", Boolean(login.ok && cookie), `status=${login.status}`);
    if (!cookie) throw new Error("Cannot proceed without auth cookie");

    // 3. Module 1: Attendance & Daily Report
    const todayAtt = await api("/api/attendance/today", { cookie });
    logResult("Module 1: Today Attendance API", todayAtt.ok && todayAtt.data?.success, `status=${todayAtt.status}`);

    const todayStr = new Date(Date.now() + 5.5 * 3600000).toISOString().split("T")[0];
    const dailyAtt = await api(`/api/attendance/company?date=${todayStr}`, { cookie });
    logResult("Module 1: Admin Daily Discipline Report API", dailyAtt.ok && Array.isArray(dailyAtt.data?.records), `records=${dailyAtt.data?.records?.length ?? 0}`);

    // 4. Module 2: Notifications & Frontend PWA assets
    const notifs = await api("/api/notifications", { cookie });
    logResult("Module 2: Notifications API", notifs.ok, `status=${notifs.status}`);

    try {
        const manRes = await fetch(`${BASE_WEB}/manifest.webmanifest`);
        const swRes = await fetch(`${BASE_WEB}/sw.js`);
        logResult("Module 2: PWA Manifest & Service Worker", manRes.ok && swRes.ok, `manifest=${manRes.status}, sw=${swRes.status}`);
    } catch (e) {
        logResult("Module 2: PWA Manifest & Service Worker", false, e.message);
    }

    // 5. Module 3: Security PIN & Payslips
    const pinRes = await api("/api/user/verify-pin", { method: "POST", cookie, body: { pin: "123456" } });
    const payrollToken = pinRes.data?.payrollToken;
    logResult("Module 3: Security PIN Verification", Boolean(pinRes.ok && payrollToken), `status=${pinRes.status}`);

    const mySlips = await api("/api/payroll/my", { cookie });
    logResult("Module 3: My Payslips API", mySlips.ok && Array.isArray(mySlips.data?.runs), `runs=${mySlips.data?.runs?.length ?? 0}`);

    // 6. Module 4: Leads & Quotes (Proposal No, Page Numbers, Our Policies)
    const quotesRes = await api("/api/quotes", { cookie });
    const firstQuote = quotesRes.data?.quotes?.[0];
    logResult("Module 4: Quotes List API", quotesRes.ok, `quotes=${quotesRes.data?.quotes?.length ?? 0}`);
    if (firstQuote?._id) {
        const htmlRes = await api(`/api/quotes/${firstQuote._id}/html`, { cookie });
        const html = typeof htmlRes.data === "string" ? htmlRes.data : "";
        const hasPropNo = html.includes("Proposal No:");
        const hasPageCounter = html.includes("counter(pageNum)");
        const hasPolicies = html.includes("Our Policies");
        logResult("Module 4: Quote HTML (Proposal No + Page No + Our Policies)", htmlRes.ok && hasPropNo && hasPageCounter && hasPolicies, `propNo=${hasPropNo}, pageCounter=${hasPageCounter}, policies=${hasPolicies}`);
    }

    // 7. Module 5: GST & Non-GST Invoices + Part-Payment + Due Summary
    const gstCreate = await api("/api/invoices", {
        method: "POST",
        cookie,
        payrollToken,
        body: {
            billType: "gst",
            clientName: "E2E Test Client",
            clientPhone: "9999999999",
            clientGstin: "09AAACD1234F1Z5",
            items: [{ description: "Software Development", qty: 1, rate: 10000 }],
            gstRate: 18,
            initialPayment: { amount: 5000, mode: "UPI", referenceNo: "E2E-UTR-1" },
        },
    });
    const gstInv = gstCreate.data?.invoice;
    const gstMathOk = gstInv && gstInv.totalAmount === 11800 && gstInv.paidAmount === 5000 && gstInv.dueAmount === 6800 && gstInv.status === "partial";
    logResult("Module 5: Create GST Invoice + Initial Part-Payment", Boolean(gstCreate.ok && gstMathOk), `total=${gstInv?.totalAmount}, due=${gstInv?.dueAmount}, status=${gstInv?.status}`);

    if (gstInv?._id) {
        const partPay = await api(`/api/invoices/${gstInv._id}/payments`, {
            method: "POST",
            cookie,
            payrollToken,
            body: { amount: 6800, mode: "Bank Transfer", referenceNo: "E2E-UTR-2" },
        });
        logResult("Module 5: Record Remaining Part-Payment -> Paid", Boolean(partPay.ok && partPay.data?.invoice?.status === "paid" && partPay.data?.invoice?.dueAmount === 0), `status=${partPay.data?.invoice?.status}`);
        await api(`/api/invoices/${gstInv._id}`, { method: "DELETE", cookie, payrollToken });
    }

    const nonGstCreate = await api("/api/invoices", {
        method: "POST",
        cookie,
        payrollToken,
        body: {
            billType: "non_gst",
            clientName: "E2E Non-GST Client",
            items: [{ description: "Consulting", qty: 1, rate: 5000 }],
        },
    });
    const nonGstInv = nonGstCreate.data?.invoice;
    logResult("Module 5: Create Non-GST Bill (0% GST)", Boolean(nonGstCreate.ok && nonGstInv?.gstAmount === 0 && nonGstInv?.totalAmount === 5000), `no=${nonGstInv?.invoiceNumber}`);
    if (nonGstInv?._id) await api(`/api/invoices/${nonGstInv._id}`, { method: "DELETE", cookie, payrollToken });

    const dueRes = await api("/api/invoices/due-summary", { cookie, payrollToken });
    logResult("Module 5: Due & Pending Payments Summary API", dueRes.ok && Array.isArray(dueRes.data?.clients), `clientsWithDue=${dueRes.data?.clients?.length ?? 0}`);

    // 8. Module 6: Expense Heads, Ad Expense & P&L
    const headsRes = await api("/api/expenses/heads", { cookie, payrollToken });
    logResult("Module 6: Expense Heads API", Boolean(headsRes.ok && headsRes.data?.heads?.length > 0), `heads=${headsRes.data?.heads?.length ?? 0}`);

    const adHead = headsRes.data?.heads?.find((h) => h.category === "ads") || headsRes.data?.heads?.[0];
    const expCreate = await api("/api/expenses", {
        method: "POST",
        cookie,
        payrollToken,
        body: { headId: adHead?._id, headName: adHead?.name || "Ad Expense", category: "ads", amount: 5000, note: "E2E Ad Spend" },
    });
    const expId = expCreate.data?.expense?._id;
    logResult("Module 6: Record Ad Expense (₹5,000)", Boolean(expCreate.ok && expId), `id=${expId}`);

    const month = new Date().toISOString().slice(0, 7);
    const pnlRes = await api(`/api/expenses/pnl?month=${month}`, { cookie, payrollToken });
    logResult("Module 6: Monthly P&L API", Boolean(pnlRes.ok && pnlRes.data?.summary?.adExpenseTotal >= 5000), `income=${pnlRes.data?.summary?.totalIncome}, expense=${pnlRes.data?.summary?.totalExpense}`);

    if (expId) await api(`/api/expenses/${expId}`, { method: "DELETE", cookie, payrollToken });

    const passed = results.filter((r) => r.ok).length;
    console.log(`\n📊 Summary: ${passed}/${results.length} tests passed.\n`);
    if (passed !== results.length) process.exit(1);
}

run().catch((err) => {
    console.error("E2E Fatal Error:", err);
    process.exit(1);
});
