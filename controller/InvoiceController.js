import Invoice from "../models/InvoiceSchema.js";
import User from "../models/UserSchema.js";

const resolveCompanyId = async (req) => {
    if (req.user.role === "super_admin" && req.query.companyId) return req.query.companyId;
    if (req.user.company) return req.user.company;
    const u = await User.findById(req.user.userId).select("companyId").lean();
    return u?.companyId || null;
};

export const nextInvoiceNumber = async (companyId, billType) => {
    const year = new Date().getFullYear();
    const prefix = billType === "gst" ? `DC-GST-${year}-` : `DC-BILL-${year}-`;
    const count = await Invoice.countDocuments({ companyId, billType });
    let seq = count + 1;
    let candidate = `${prefix}${String(seq).padStart(4, "0")}`;
    while (await Invoice.exists({ companyId, invoiceNumber: candidate })) {
        seq++;
        candidate = `${prefix}${String(seq).padStart(4, "0")}`;
    }
    return candidate;
};

// POST /api/invoices
export const createInvoice = async (req, res) => {
    try {
        const companyId = req.body.companyId || (await resolveCompanyId(req));
        const {
            billType = "gst",
            clientId, leadId, projectId, quoteId,
            clientName, clientPhone, clientEmail, clientAddress, clientGstin,
            invoiceDate, dueDate, items = [], gstRate, notes, initialPayment,
        } = req.body;

        if (!clientName?.trim()) {
            return res.status(400).json({ success: false, message: "Client name is required" });
        }
        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, message: "At least one line item is required" });
        }

        const cleanItems = items.map((it) => {
            const qty = Math.max(0, Number(it.qty) || 1);
            const rate = Math.max(0, Number(it.rate) || 0);
            const amount = parseFloat((qty * rate).toFixed(2));
            return { description: String(it.description || "").trim() || "Service", qty, rate, amount };
        });

        const subTotal = parseFloat(cleanItems.reduce((s, it) => s + it.amount, 0).toFixed(2));
        const effectiveGstRate = billType === "gst" ? (Number(gstRate) || 18) : 0;
        const gstAmount = parseFloat(((subTotal * effectiveGstRate) / 100).toFixed(2));
        const totalAmount = parseFloat((subTotal + gstAmount).toFixed(2));

        const payments = [];
        let paidAmount = 0;
        if (initialPayment && Number(initialPayment.amount) > 0) {
            const amt = parseFloat(Number(initialPayment.amount).toFixed(2));
            payments.push({
                amount: amt,
                date: initialPayment.date || invoiceDate || new Date().toISOString().split("T")[0],
                mode: initialPayment.mode || "UPI",
                referenceNo: initialPayment.referenceNo || "",
                note: initialPayment.note || "Initial payment",
                recordedBy: req.user.userId,
            });
            paidAmount = amt;
        }

        const dueAmount = Math.max(0, parseFloat((totalAmount - paidAmount).toFixed(2)));
        const status = dueAmount <= 0 ? "paid" : paidAmount > 0 ? "partial" : "unpaid";
        const invoiceNumber = await nextInvoiceNumber(companyId, billType);

        const invoice = await Invoice.create({
            companyId,
            invoiceNumber,
            billType,
            clientId: clientId || null,
            leadId: leadId || null,
            projectId: projectId || null,
            quoteId: quoteId || null,
            clientName: clientName.trim(),
            clientPhone: (clientPhone || "").trim(),
            clientEmail: (clientEmail || "").trim(),
            clientAddress: (clientAddress || "").trim(),
            clientGstin: billType === "gst" ? (clientGstin || "").trim() : "",
            invoiceDate: invoiceDate || new Date().toISOString().split("T")[0],
            dueDate: dueDate || "",
            items: cleanItems,
            subTotal,
            gstRate: effectiveGstRate,
            gstAmount,
            totalAmount,
            payments,
            paidAmount,
            dueAmount,
            status,
            notes: (notes || "").trim(),
            createdBy: req.user.userId,
            updatedBy: req.user.userId,
        });

        res.status(201).json({ success: true, invoice, message: `${billType === "gst" ? "GST" : "Non-GST"} Invoice created` });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

// GET /api/invoices?billType=gst|non_gst&month=YYYY-MM&status=...&search=...
export const getInvoices = async (req, res) => {
    try {
        const companyId = await resolveCompanyId(req);
        const { billType, status, month, search, clientId, leadId } = req.query;

        const filter = { isDeleted: false };
        if (req.user.role !== "super_admin" && companyId) filter.companyId = companyId;
        if (billType && ["gst", "non_gst"].includes(billType)) filter.billType = billType;
        if (status && ["unpaid", "partial", "paid", "cancelled"].includes(status)) filter.status = status;
        if (month) filter.invoiceDate = { $regex: `^${month}` };
        if (clientId) filter.clientId = clientId;
        if (leadId) filter.leadId = leadId;
        if (search?.trim()) {
            const rx = new RegExp(search.trim(), "i");
            filter.$or = [{ invoiceNumber: rx }, { clientName: rx }, { clientPhone: rx }];
        }

        const invoices = await Invoice.find(filter)
            .populate("projectId", "name")
            .populate("clientId", "firstName lastName email phone")
            .populate("leadId", "orgName contactNumber")
            .sort({ invoiceDate: -1, createdAt: -1 });

        const summary = invoices.reduce(
            (acc, inv) => {
                if (inv.status === "cancelled") return acc;
                acc.totalBilled += inv.totalAmount || 0;
                acc.totalPaid += inv.paidAmount || 0;
                acc.totalDue += inv.dueAmount || 0;
                if (inv.billType === "gst") acc.gstTotal += inv.totalAmount || 0;
                else acc.nonGstTotal += inv.totalAmount || 0;
                return acc;
            },
            { totalBilled: 0, totalPaid: 0, totalDue: 0, gstTotal: 0, nonGstTotal: 0 }
        );

        res.json({ success: true, invoices, summary });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

// POST /api/invoices/:id/payments — record a part-payment
export const addPartPayment = async (req, res) => {
    try {
        const { amount, date, mode, referenceNo, note } = req.body;
        const payAmt = parseFloat(Number(amount).toFixed(2));
        if (!payAmt || payAmt <= 0) {
            return res.status(400).json({ success: false, message: "Valid payment amount is required" });
        }

        const invoice = await Invoice.findOne({ _id: req.params.id, isDeleted: false });
        if (!invoice) return res.status(404).json({ success: false, message: "Invoice not found" });

        invoice.payments.push({
            amount: payAmt,
            date: date || new Date().toISOString().split("T")[0],
            mode: mode || "UPI",
            referenceNo: (referenceNo || "").trim(),
            note: (note || "").trim(),
            recordedBy: req.user.userId,
        });

        invoice.paidAmount = parseFloat(invoice.payments.reduce((s, p) => s + (p.amount || 0), 0).toFixed(2));
        invoice.dueAmount = Math.max(0, parseFloat((invoice.totalAmount - invoice.paidAmount).toFixed(2)));
        invoice.status = invoice.dueAmount <= 0 ? "paid" : "partial";
        invoice.updatedBy = req.user.userId;

        await invoice.save();
        res.json({ success: true, invoice, message: "Part-payment recorded" });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

// GET /api/invoices/due-summary — pending/due payments grouped by client
export const getDueSummary = async (req, res) => {
    try {
        const companyId = await resolveCompanyId(req);
        const filter = { isDeleted: false, status: { $in: ["unpaid", "partial"] }, dueAmount: { $gt: 0 } };
        if (req.user.role !== "super_admin" && companyId) filter.companyId = companyId;

        const invoices = await Invoice.find(filter).sort({ invoiceDate: 1 }).lean();
        const byClient = new Map();
        for (const inv of invoices) {
            const key = (inv.clientPhone || inv.clientName || "").toLowerCase();
            if (!byClient.has(key)) {
                byClient.set(key, {
                    clientName: inv.clientName,
                    clientPhone: inv.clientPhone,
                    clientEmail: inv.clientEmail,
                    totalBilled: 0,
                    totalPaid: 0,
                    totalDue: 0,
                    invoices: [],
                });
            }
            const entry = byClient.get(key);
            entry.totalBilled += inv.totalAmount || 0;
            entry.totalPaid += inv.paidAmount || 0;
            entry.totalDue += inv.dueAmount || 0;
            entry.invoices.push({
                _id: inv._id,
                invoiceNumber: inv.invoiceNumber,
                billType: inv.billType,
                invoiceDate: inv.invoiceDate,
                totalAmount: inv.totalAmount,
                paidAmount: inv.paidAmount,
                dueAmount: inv.dueAmount,
                status: inv.status,
            });
        }

        const clients = Array.from(byClient.values()).sort((a, b) => b.totalDue - a.totalDue);
        const grandDue = clients.reduce((s, c) => s + c.totalDue, 0);
        res.json({ success: true, clients, grandDue });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

// DELETE /api/invoices/:id
export const deleteInvoice = async (req, res) => {
    try {
        const inv = await Invoice.findByIdAndUpdate(
            req.params.id,
            { isDeleted: true, updatedBy: req.user.userId },
            { new: true }
        );
        if (!inv) return res.status(404).json({ success: false, message: "Invoice not found" });
        res.json({ success: true, message: "Invoice deleted" });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
