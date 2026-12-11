import ExpenseHead from "../models/ExpenseHeadSchema.js";
import Expense from "../models/ExpenseSchema.js";
import Invoice from "../models/InvoiceSchema.js";
import Payment from "../models/PaymentSchema.js";
import PayrollRun from "../models/PayrollRunSchema.js";
import User from "../models/UserSchema.js";
import { decryptField } from "../utills/cryptoHelper.js";

const DEFAULT_HEADS = [
    { name: "Lucknow Office Rent", category: "office_rent" },
    { name: "Kanpur Office Rent", category: "office_rent" },
    { name: "Gorakhpur Office Rent", category: "office_rent" },
    { name: "Electricity Bill Lucknow Office", category: "utility" },
    { name: "Gorakhpur Office Wi-Fi Bill", category: "utility" },
    { name: "Sweeper & Office Maintenance", category: "maintenance" },
    { name: "Ad Expense (Meta / Google Ads)", category: "ads" },
];

const resolveCompanyId = async (req) => {
    if (req.user.role === "super_admin" && req.query.companyId) return req.query.companyId;
    if (req.user.company) return req.user.company;
    const u = await User.findById(req.user.userId).select("companyId").lean();
    return u?.companyId || null;
};

// GET /api/expenses/heads
export const getExpenseHeads = async (req, res) => {
    try {
        const companyId = await resolveCompanyId(req);
        const filter = { isActive: true };
        if (req.user.role !== "super_admin" && companyId) filter.companyId = companyId;

        let heads = await ExpenseHead.find(filter).sort({ name: 1 });
        if (heads.length === 0 && companyId) {
            await ExpenseHead.insertMany(
                DEFAULT_HEADS.map((h) => ({ ...h, companyId, createdBy: req.user.userId })),
                { ordered: false }
            ).catch(() => {});
            heads = await ExpenseHead.find(filter).sort({ name: 1 });
        }
        res.json({ success: true, heads });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

// POST /api/expenses/heads
export const createExpenseHead = async (req, res) => {
    try {
        const companyId = req.body.companyId || (await resolveCompanyId(req));
        const { name, category = "other" } = req.body;
        if (!name?.trim()) return res.status(400).json({ success: false, message: "Head name is required" });

        const head = await ExpenseHead.create({
            companyId,
            name: name.trim(),
            category,
            createdBy: req.user.userId,
        });
        res.status(201).json({ success: true, head, message: "Expense head created" });
    } catch (err) {
        if (err.code === 11000) return res.status(409).json({ success: false, message: "Expense head already exists" });
        res.status(500).json({ success: false, message: err.message });
    }
};

// POST /api/expenses
export const createExpense = async (req, res) => {
    try {
        const companyId = req.body.companyId || (await resolveCompanyId(req));
        const { headId, headName, category, amount, date, paymentMode, referenceNo, note } = req.body;
        const amt = parseFloat(Number(amount).toFixed(2));
        if (!amt || amt <= 0) return res.status(400).json({ success: false, message: "Valid amount is required" });

        let resolvedHeadName = headName?.trim();
        let resolvedCategory = category || "other";
        if (headId) {
            const head = await ExpenseHead.findById(headId).lean();
            if (head) {
                resolvedHeadName = head.name;
                resolvedCategory = head.category || resolvedCategory;
            }
        }
        if (!resolvedHeadName) return res.status(400).json({ success: false, message: "Expense head is required" });

        const expense = await Expense.create({
            companyId,
            headId: headId || null,
            headName: resolvedHeadName,
            category: resolvedCategory,
            amount: amt,
            date: date || new Date().toISOString().split("T")[0],
            paymentMode: paymentMode || "UPI",
            referenceNo: (referenceNo || "").trim(),
            note: (note || "").trim(),
            createdBy: req.user.userId,
            updatedBy: req.user.userId,
        });

        res.status(201).json({ success: true, expense, message: "Expense recorded" });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

// DELETE /api/expenses/:id
export const deleteExpense = async (req, res) => {
    try {
        const exp = await Expense.findByIdAndUpdate(req.params.id, { isDeleted: true, updatedBy: req.user.userId }, { new: true });
        if (!exp) return res.status(404).json({ success: false, message: "Expense not found" });
        res.json({ success: true, message: "Expense deleted" });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

// GET /api/expenses/pnl?month=YYYY-MM
export const getProfitAndLoss = async (req, res) => {
    try {
        const companyId = await resolveCompanyId(req);
        const month = req.query.month || new Date().toISOString().slice(0, 7);
        const companyFilter = req.user.role !== "super_admin" && companyId ? { companyId } : {};

        const [expenses, invoices, approvedPayments, payrollRuns] = await Promise.all([
            Expense.find({ ...companyFilter, isDeleted: false, date: { $regex: `^${month}` } }).sort({ date: -1, createdAt: -1 }).lean(),
            Invoice.find({ ...companyFilter, isDeleted: false, status: { $ne: "cancelled" } }).lean(),
            Payment.find({
                ...companyFilter,
                status: "approved",
                createdAt: {
                    $gte: new Date(`${month}-01T00:00:00.000Z`),
                    $lte: new Date(`${month}-31T23:59:59.999Z`),
                },
            }).lean(),
            PayrollRun.find({ ...companyFilter, month, status: { $in: ["approved", "paid"] } }).lean(),
        ]);

        // 1. Income from Invoice part-payments received in this month
        let gstIncome = 0;
        let nonGstIncome = 0;
        const dailyMap = new Map();
        const addDaily = (dateStr, inc = 0, exp = 0) => {
            if (!dateStr) return;
            if (!dailyMap.has(dateStr)) dailyMap.set(dateStr, { date: dateStr, income: 0, expense: 0 });
            const row = dailyMap.get(dateStr);
            row.income += inc;
            row.expense += exp;
        };

        for (const inv of invoices) {
            for (const p of inv.payments || []) {
                if (String(p.date || "").startsWith(month)) {
                    const amt = Number(p.amount) || 0;
                    if (inv.billType === "gst") gstIncome += amt;
                    else nonGstIncome += amt;
                    addDaily(p.date, amt, 0);
                }
            }
        }

        // 2. Income from approved Project Milestone Payments (Payments module)
        let milestoneIncome = 0;
        for (const pay of approvedPayments) {
            const amt = Number(decryptField(pay.amount)) || 0;
            milestoneIncome += amt;
            const dStr = new Date(pay.reviewedAt || pay.createdAt).toISOString().split("T")[0];
            addDaily(dStr, amt, 0);
        }

        // 3. Manual & Ad Expenses + Head-wise breakdown
        let manualExpenseTotal = 0;
        let adExpenseTotal = 0;
        const headBreakdownMap = new Map();
        for (const exp of expenses) {
            const amt = Number(exp.amount) || 0;
            manualExpenseTotal += amt;
            if (exp.category === "ads") adExpenseTotal += amt;
            addDaily(exp.date, 0, amt);

            const hKey = exp.headName || "Other";
            headBreakdownMap.set(hKey, (headBreakdownMap.get(hKey) || 0) + amt);
        }

        // 4. Automatic Salary Expense from approved/paid PayrollRuns for this month
        let salaryExpenseTotal = 0;
        for (const run of payrollRuns) {
            salaryExpenseTotal += Number(decryptField(run.netSalary)) || 0;
        }
        if (salaryExpenseTotal > 0) {
            headBreakdownMap.set("Employee Salaries (Auto)", salaryExpenseTotal);
        }

        const totalIncome = parseFloat((gstIncome + nonGstIncome + milestoneIncome).toFixed(2));
        const totalExpense = parseFloat((manualExpenseTotal + salaryExpenseTotal).toFixed(2));
        const netProfit = parseFloat((totalIncome - totalExpense).toFixed(2));

        const headBreakdown = Array.from(headBreakdownMap.entries())
            .map(([name, amount]) => ({ name, amount: parseFloat(amount.toFixed(2)) }))
            .sort((a, b) => b.amount - a.amount);

        const dailySummary = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));

        res.json({
            success: true,
            month,
            summary: {
                totalIncome,
                gstIncome: parseFloat(gstIncome.toFixed(2)),
                nonGstIncome: parseFloat(nonGstIncome.toFixed(2)),
                milestoneIncome: parseFloat(milestoneIncome.toFixed(2)),
                totalExpense,
                manualExpenseTotal: parseFloat(manualExpenseTotal.toFixed(2)),
                adExpenseTotal: parseFloat(adExpenseTotal.toFixed(2)),
                salaryExpenseTotal: parseFloat(salaryExpenseTotal.toFixed(2)),
                netProfit,
            },
            headBreakdown,
            dailySummary,
            expenses,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
