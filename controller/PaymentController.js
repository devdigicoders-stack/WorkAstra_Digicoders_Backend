import Payment from "../models/PaymentSchema.js";
import SystemSettings from "../models/SystemSettingsSchema.js";
import User from "../models/UserSchema.js";
import Project from "../models/ProjectSchema.js";
import Invoice from "../models/InvoiceSchema.js";
import { nextInvoiceNumber } from "./InvoiceController.js";
import { uploadToCloudinary } from "../middleware/multer.js";
import { createNotification } from "../utills/notificationHelper.js";
import { getSubordinateIds } from "../utills/hierarchyHelper.js";
import { encryptField, decryptField, encryptPaymentRecord, decryptPaymentRecord } from "../utills/cryptoHelper.js";

const getTodayIST = () => {
    const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
    return ist.toISOString().split("T")[0];
};

const getPaymentProjectCredit = (p) => {
    const raw = p?.baseAmount !== undefined && p?.baseAmount !== null
        ? decryptField(p.baseAmount)
        : decryptField(p?.amount);
    return Number(raw) || 0;
};

// Update global UPI / QR details (GST & Non-GST QRs with optional uploaded QR image, Bank & Person Name)
export const updateUpiDetails = async (req, res) => {
    try {
        const parseMaybeJson = (v) => {
            if (typeof v === "string") {
                try { return JSON.parse(v); } catch { return {}; }
            }
            return v;
        };

        const rawGst = parseMaybeJson(req.body.gstUpiDetails);
        const rawNonGst = parseMaybeJson(req.body.nonGstUpiDetails);
        const { upiId, payeeName, bankName } = req.body;

        let settings = await SystemSettings.findOne();
        if (!settings) {
            settings = new SystemSettings();
        }

        const gstId = rawGst?.upiId?.trim() ?? settings.gstUpiDetails?.upiId ?? "";
        const gstName = rawGst?.payeeName?.trim() ?? settings.gstUpiDetails?.payeeName ?? "";
        const gstBank = rawGst?.bankName?.trim() ?? settings.gstUpiDetails?.bankName ?? "";
        const gstAccountNumber = rawGst?.accountNumber?.trim() ?? settings.gstUpiDetails?.accountNumber ?? "";
        const gstIfscCode = (rawGst?.ifscCode?.trim() ?? settings.gstUpiDetails?.ifscCode ?? "").toUpperCase();
        const rawGstRate = rawGst?.gstRate;
        const parsedGstRate = rawGstRate !== undefined && rawGstRate !== null && rawGstRate !== ""
            ? Math.min(100, Math.max(0, parseFloat(Number(rawGstRate).toFixed(2))))
            : (settings.gstUpiDetails?.gstRate ?? 18);
        if (Number.isNaN(parsedGstRate)) {
            return res.status(400).json({ message: "Valid GST percentage (0-100) is required", success: false });
        }

        const nonGstId = rawNonGst?.upiId?.trim() ?? upiId?.trim() ?? settings.nonGstUpiDetails?.upiId ?? "";
        const nonGstName = rawNonGst?.payeeName?.trim() ?? payeeName?.trim() ?? settings.nonGstUpiDetails?.payeeName ?? "";
        const nonGstBank = rawNonGst?.bankName?.trim() ?? bankName?.trim() ?? settings.nonGstUpiDetails?.bankName ?? "";
        const nonGstAccountNumber = rawNonGst?.accountNumber?.trim() ?? req.body.accountNumber?.trim() ?? settings.nonGstUpiDetails?.accountNumber ?? "";
        const nonGstIfscCode = (rawNonGst?.ifscCode?.trim() ?? req.body.ifscCode?.trim() ?? settings.nonGstUpiDetails?.ifscCode ?? "").toUpperCase();

        let gstQrImage = settings.gstUpiDetails?.qrImage?.url
            ? { url: settings.gstUpiDetails.qrImage.url, publicId: settings.gstUpiDetails.qrImage.publicId || "" }
            : { url: "", publicId: "" };
        if (rawGst?.removeQr) {
            gstQrImage = { url: "", publicId: "" };
        }
        const gstQrFile = req.files?.gstQrImage?.[0];
        if (gstQrFile) {
            const uploadedGst = await uploadToCloudinary(gstQrFile, "qr_codes");
            gstQrImage = { url: uploadedGst.url, publicId: uploadedGst.publicId || "" };
        }

        let nonGstQrImage = settings.nonGstUpiDetails?.qrImage?.url
            ? { url: settings.nonGstUpiDetails.qrImage.url, publicId: settings.nonGstUpiDetails.qrImage.publicId || "" }
            : { url: "", publicId: "" };
        if (rawNonGst?.removeQr) {
            nonGstQrImage = { url: "", publicId: "" };
        }
        const nonGstQrFile = req.files?.nonGstQrImage?.[0];
        if (nonGstQrFile) {
            const uploadedNonGst = await uploadToCloudinary(nonGstQrFile, "qr_codes");
            nonGstQrImage = { url: uploadedNonGst.url, publicId: uploadedNonGst.publicId || "" };
        }

        if (!gstId && !gstQrImage.url && !gstAccountNumber && !nonGstId && !nonGstQrImage.url && !nonGstAccountNumber) {
            return res.status(400).json({ message: "Please provide a QR image, UPI ID, or Account Number for GST or Non-GST", success: false });
        }

        if (rawGst !== undefined) {
            settings.gstUpiDetails = {
                upiId: gstId,
                payeeName: gstName,
                bankName: gstBank,
                accountNumber: gstAccountNumber,
                ifscCode: gstIfscCode,
                qrImage: gstQrImage,
                gstRate: parsedGstRate,
            };
        }
        if (rawNonGst !== undefined || upiId !== undefined) {
            const nextNonGst = {
                upiId: nonGstId,
                payeeName: nonGstName,
                bankName: nonGstBank,
                accountNumber: nonGstAccountNumber,
                ifscCode: nonGstIfscCode,
                qrImage: nonGstQrImage,
            };
            settings.nonGstUpiDetails = nextNonGst;
            settings.upiDetails = nextNonGst;
        }
        settings.updatedBy = req.user.userId;

        await settings.save();
        res.status(200).json({
            message: "QR & Bank details updated successfully",
            success: true,
            data: {
                upiDetails: settings.upiDetails,
                gstUpiDetails: settings.gstUpiDetails,
                nonGstUpiDetails: settings.nonGstUpiDetails,
            },
        });
    } catch (error) {
        console.error("Error updating UPI details:", error);
        res.status(500).json({ message: "Failed to update QR details", success: false });
    }
};

// Get global UPI details (GST & Non-GST QRs)
export const getUpiDetails = async (req, res) => {
    try {
        const settings = await SystemSettings.findOne();
        const configuredGstRate = settings?.gstUpiDetails?.gstRate != null ? Number(settings.gstUpiDetails.gstRate) : 18;
        const gst = {
            upiId: settings?.gstUpiDetails?.upiId || "",
            payeeName: settings?.gstUpiDetails?.payeeName || "",
            bankName: settings?.gstUpiDetails?.bankName || "",
            accountNumber: settings?.gstUpiDetails?.accountNumber || "",
            ifscCode: settings?.gstUpiDetails?.ifscCode || "",
            qrImage: settings?.gstUpiDetails?.qrImage?.url ? settings.gstUpiDetails.qrImage : { url: "", publicId: "" },
            gstRate: configuredGstRate,
        };
        const hasExplicitNonGst = Boolean(
            settings?.nonGstUpiDetails &&
            (settings.nonGstUpiDetails.upiId || settings.nonGstUpiDetails.qrImage?.url || settings.nonGstUpiDetails.payeeName || settings.nonGstUpiDetails.bankName || settings.nonGstUpiDetails.accountNumber || settings.nonGstUpiDetails.ifscCode)
        );
        const nonGst = hasExplicitNonGst
            ? {
                upiId: settings.nonGstUpiDetails.upiId || "",
                payeeName: settings.nonGstUpiDetails.payeeName || "",
                bankName: settings.nonGstUpiDetails.bankName || "",
                accountNumber: settings.nonGstUpiDetails.accountNumber || "",
                ifscCode: settings.nonGstUpiDetails.ifscCode || "",
                qrImage: settings.nonGstUpiDetails.qrImage?.url ? settings.nonGstUpiDetails.qrImage : { url: "", publicId: "" },
            }
            : (settings?.upiDetails?.upiId || settings?.upiDetails?.qrImage?.url || settings?.upiDetails?.accountNumber
                ? {
                    upiId: settings.upiDetails.upiId || "",
                    payeeName: settings.upiDetails.payeeName || "",
                    bankName: settings.upiDetails.bankName || "",
                    accountNumber: settings.upiDetails.accountNumber || "",
                    ifscCode: settings.upiDetails.ifscCode || "",
                    qrImage: settings.upiDetails.qrImage?.url ? settings.upiDetails.qrImage : { url: "", publicId: "" },
                }
                : { upiId: "", payeeName: "", bankName: "", accountNumber: "", ifscCode: "", qrImage: { url: "", publicId: "" } });

        if (!gst.upiId && !gst.qrImage?.url && !gst.accountNumber && !nonGst.upiId && !nonGst.qrImage?.url && !nonGst.accountNumber) {
            return res.status(404).json({ message: "QR / UPI details not found", success: false });
        }
        res.status(200).json({
            success: true,
            upiDetails: settings?.upiDetails || nonGst,
            gstUpiDetails: gst,
            nonGstUpiDetails: nonGst,
        });
    } catch (error) {
        console.error("Error fetching UPI details:", error);
        res.status(500).json({ message: "Failed to fetch UPI details", success: false });
    }
};

// User submits a payment
export const submitPayment = async (req, res) => {
    try {
        const { amount, baseAmount, billType, transactionId, remark, projectId, clientGstin } = req.body;
        const userId = req.user.userId;

        if (!req.file) {
            return res.status(400).json({ message: "Payment screenshot is required", success: false });
        }
        const numericBase = parseFloat(Number(baseAmount || amount).toFixed(2));
        if (!numericBase || numericBase <= 0 || !transactionId?.trim()) {
            return res.status(400).json({ message: "Valid amount and Transaction ID are required", success: false });
        }

        const effectiveBillType = billType === "gst" ? "gst" : "non_gst";
        let configuredGstRate = 18;
        if (effectiveBillType === "gst") {
            const settings = await SystemSettings.findOne().select("gstUpiDetails.gstRate").lean();
            if (settings?.gstUpiDetails?.gstRate != null && !Number.isNaN(Number(settings.gstUpiDetails.gstRate))) {
                configuredGstRate = Math.min(100, Math.max(0, Number(settings.gstUpiDetails.gstRate)));
            }
        }
        const gstRate = effectiveBillType === "gst" ? configuredGstRate : 0;
        const gstAmount = effectiveBillType === "gst" ? parseFloat(((numericBase * gstRate) / 100).toFixed(2)) : 0;
        const totalAmount = parseFloat((numericBase + gstAmount).toFixed(2));

        const user = await User.findById(userId).select("companyId");
        const companyId = req.user.company || user?.companyId;

        let validProjectId = null;
        if (projectId && projectId !== "null" && projectId !== "undefined" && projectId !== "") {
            validProjectId = projectId;
        }

        if (validProjectId) {
            const proj = await Project.findOne({ _id: validProjectId, isDeleted: false }).select("price receivedAmount name").lean();
            if (!proj) {
                return res.status(404).json({ message: "Selected project not found", success: false });
            }
            const dealPrice = Number(decryptField(proj.price)) || 0;
            if (dealPrice > 0) {
                const approvedPays = await Payment.find({ projectId: validProjectId, status: "approved" }).lean();
                const receivedTotal = approvedPays.reduce((sum, p) => sum + getPaymentProjectCredit(p), 0);
                const remainingDue = Math.max(0, parseFloat((dealPrice - receivedTotal).toFixed(2)));
                if (remainingDue <= 0) {
                    return res.status(400).json({
                        message: `Project "${proj.name}" is already fully paid (Due: ₹0). No additional payment can be submitted.`,
                        success: false,
                    });
                }
                if (numericBase > remainingDue) {
                    return res.status(400).json({
                        message: `Amount (₹${numericBase.toLocaleString("en-IN")}) cannot exceed remaining project due (₹${remainingDue.toLocaleString("en-IN")}).`,
                        success: false,
                    });
                }
            }
        }

        const screenshot = await uploadToCloudinary(req.file, "payments");
        const normalizedGstin = effectiveBillType === "gst" ? String(clientGstin || "").trim().toUpperCase() : "";

        const payment = new Payment({
            userId,
            companyId,
            projectId: validProjectId,
            billType: effectiveBillType,
            clientGstin: normalizedGstin,
            baseAmount: encryptField(numericBase),
            gstRate,
            gstAmount: encryptField(gstAmount),
            amount: encryptField(totalAmount),
            transactionId: encryptField(transactionId.trim()),
            remark,
            screenshot: {
                url: screenshot.url,
                publicId: screenshot.publicId
            }
        });

        await payment.save();

        // Notify admins about the new payment
        try {
            const admins = await User.find({ "role": { $exists: true } }).populate("role");
            const notifyAdminIds = admins
                .filter(u => u.role?.name === "super_admin" || (u.role?.permissions || []).includes("MANAGE_PAYMENTS"))
                .filter(u => !u.companyId || u.companyId.toString() === companyId?.toString())
                .map(u => u._id);

            if (notifyAdminIds.length > 0) {
                const userObj = await User.findById(userId).select("firstName lastName");
                let projectText = "";
                if (validProjectId) {
                    const proj = await Project.findById(validProjectId).select("name");
                    if (proj) projectText = ` for project "${proj.name}"`;
                }

                const taxLabel = effectiveBillType === "gst" ? ` (GST: ₹${numericBase} + ${gstRate}% GST)` : " (Non-GST)";
                await createNotification({
                    userId: notifyAdminIds,
                    title: "New Payment Uploaded",
                    message: `${userObj?.firstName || "A client"} uploaded a payment of ₹${totalAmount}${taxLabel}${projectText}.`,
                    type: "system",
                    createdBy: userId
                });
            }
        } catch (notifErr) {
            console.error("Notification error in submitPayment:", notifErr);
        }

        res.status(201).json({ message: "Payment submitted successfully", success: true, payment: decryptPaymentRecord(payment) });
    } catch (error) {
        console.error("Error submitting payment:", error);
        res.status(500).json({ message: "Failed to submit payment", success: false });
    }
};

// User gets their own payments
export const getMyPayments = async (req, res) => {
    try {
        const userId = req.user.userId;
        const payments = await Payment.find({ userId })
            .populate("userId", "firstName lastName email phone address companyName profilePic")
            .populate("reviewedBy", "firstName lastName")
            .populate("companyId", "name address email phone logo")
            .populate("projectId", "name price receivedAmount status description")
            .populate({ path: "invoiceId", populate: { path: "projectId", select: "name" } })
            .sort({ createdAt: -1 });
        const decryptedPayments = payments.map(p => decryptPaymentRecord(p));
        res.status(200).json({ success: true, payments: decryptedPayments });
    } catch (error) {
        console.error("Error fetching payments:", error);
        res.status(500).json({ message: "Failed to fetch payments", success: false });
    }
};

// Admin gets all payments
export const getAllPayments = async (req, res) => {
    try {
        const user = await User.findById(req.user.userId).populate("role");
        const isSuperAdmin = req.user.role === 'super_admin' || user?.role?.name === 'super_admin';

        let filter = {};
        if (!isSuperAdmin) {
            let companyId = req.user.company || user?.companyId;
            if (companyId) {
                filter.companyId = companyId;
            } else {
                return res.status(200).json({ success: true, payments: [] });
            }
        }

        const payments = await Payment.find(filter)
            .populate("userId", "firstName lastName email phone address companyName profilePic")
            .populate("reviewedBy", "firstName lastName")
            .populate("companyId", "name address email phone logo")
            .populate("projectId", "name price receivedAmount status description")
            .populate({ path: "invoiceId", populate: { path: "projectId", select: "name" } })
            .sort({ createdAt: -1 });

        const decryptedPayments = payments.map(p => decryptPaymentRecord(p));
        res.status(200).json({ success: true, payments: decryptedPayments });
    } catch (error) {
        console.error("Error fetching all payments:", error);
        res.status(500).json({ message: "Failed to fetch all payments", success: false });
    }
};

// Admin updates payment status
export const updatePaymentStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { status } = req.body;
        const reviewedBy = req.user.userId;

        if (!["pending", "approved", "rejected"].includes(status)) {
            return res.status(400).json({ message: "Invalid status", success: false });
        }

        const user = await User.findById(req.user.userId).populate("role");
        const isSuperAdmin = req.user.role === 'super_admin' || user?.role?.name === 'super_admin';

        let filter = { _id: id };
        if (!isSuperAdmin) {
            let companyId = req.user.company || user?.companyId;
            if (companyId) {
                filter.companyId = companyId;
            } else {
                return res.status(404).json({ message: "Payment not found", success: false });
            }
        }

        const payment = await Payment.findOne(filter);
        if (!payment) {
            return res.status(404).json({ message: "Payment not found", success: false });
        }

        payment.status = status;
        payment.reviewedBy = reviewedBy;
        payment.reviewedAt = new Date();

        await payment.save();

        // Auto-create GST or Non-GST Invoice on approval (idempotent via payment.invoiceId)
        if (status === "approved" && !payment.invoiceId) {
            const effectiveBillType = payment.billType === "gst" ? "gst" : "non_gst";
            const baseVal = getPaymentProjectCredit(payment);
            const totalVal = Number(decryptField(payment.amount)) || baseVal;
            const gstAmtVal = payment.gstAmount != null
                ? (Number(decryptField(payment.gstAmount)) || 0)
                : Math.max(0, parseFloat((totalVal - baseVal).toFixed(2)));
            const effectiveGstRate = effectiveBillType === "gst" ? (payment.gstRate != null ? Number(payment.gstRate) : 18) : 0;

            const [payer, proj] = await Promise.all([
                User.findById(payment.userId).select("firstName lastName email phone address companyId").lean(),
                payment.projectId ? Project.findById(payment.projectId).select("name companyId").lean() : Promise.resolve(null),
            ]);
            const resolvedCompanyId = payment.companyId || proj?.companyId || payer?.companyId || null;
            const invoiceNumber = await nextInvoiceNumber(resolvedCompanyId, effectiveBillType);

            const todayStr = getTodayIST();
            const itemDesc = proj?.name || "Project Payment";

            const createdInvoice = await Invoice.create({
                companyId: resolvedCompanyId,
                invoiceNumber,
                billType: effectiveBillType,
                clientId: payment.userId,
                projectId: payment.projectId || null,
                clientName: `${payer?.firstName || ""} ${payer?.lastName || ""}`.trim() || "Client",
                clientPhone: (payer?.phone || "").trim(),
                clientEmail: (payer?.email || "").trim(),
                clientAddress: (payer?.address || "").trim(),
                clientGstin: effectiveBillType === "gst" ? (payment.clientGstin || "").trim().toUpperCase() : "",
                invoiceDate: todayStr,
                items: [{ description: itemDesc, qty: 1, rate: baseVal, amount: baseVal }],
                subTotal: baseVal,
                gstRate: effectiveGstRate,
                gstAmount: gstAmtVal,
                totalAmount: totalVal,
                payments: [{
                    amount: totalVal,
                    date: todayStr,
                    mode: "UPI",
                    referenceNo: String(decryptField(payment.transactionId) || "").trim(),
                    note: payment.remark || "Approved via Submit Payment",
                    recordedBy: reviewedBy,
                }],
                paidAmount: totalVal,
                dueAmount: 0,
                status: "paid",
                notes: payment.remark || "",
                createdBy: reviewedBy,
                updatedBy: reviewedBy,
            });

            payment.invoiceId = createdInvoice._id;
            await payment.save();
        }

        // If payment is linked to a project, recalculate project receivedAmount using base project credit
        if (payment.projectId) {
            const approvedPayments = await Payment.find({
                projectId: payment.projectId,
                status: "approved"
            });
            const totalReceived = approvedPayments.reduce((sum, p) => sum + getPaymentProjectCredit(p), 0);
            await Project.findByIdAndUpdate(payment.projectId, { receivedAmount: encryptField(totalReceived) });
        }

        // Notify user about payment status
        try {
            const readableAmount = decryptField(payment.amount);
            await createNotification({
                userId: payment.userId,
                title: `Payment ${status.charAt(0).toUpperCase() + status.slice(1)}`,
                message: `Your payment of ₹${readableAmount} has been ${status}.`,
                type: "system",
                createdBy: reviewedBy
            });
        } catch (notifErr) {
            console.error("Notification error in updatePaymentStatus:", notifErr);
        }

        const populatedPayment = await Payment.findById(payment._id)
            .populate("userId", "firstName lastName email phone address companyName profilePic")
            .populate("reviewedBy", "firstName lastName")
            .populate("companyId", "name address email phone logo")
            .populate("projectId", "name price receivedAmount status description")
            .populate("invoiceId");

        res.status(200).json({ message: `Payment ${status} successfully`, success: true, payment: decryptPaymentRecord(populatedPayment) });
    } catch (error) {
        console.error("Error updating payment status:", error);
        res.status(500).json({ message: "Failed to update payment status", success: false });
    }
};

// Super Admin / Admin gets project finance summary
export const getProjectFinances = async (req, res) => {
    try {
        const isSuperAdmin = req.user.role === "super_admin";
        const hasAdminPerm = (req.user.permissions || []).some(p =>
            ["MANAGE_PAYMENTS", "VIEW_ALL_PROJECTS", "CREATE_PROJECT"].includes(p)
        );

        let filter = { isDeleted: false };
        if (!isSuperAdmin) {
            const allowedIds = await getSubordinateIds(req.user.userId);
            if (hasAdminPerm) {
                filter.$or = [
                    { members: { $in: allowedIds } },
                    { createdBy: { $in: allowedIds } }
                ];
            } else {
                filter.$or = [
                    { members: req.user.userId },
                    { createdBy: req.user.userId },
                    { clientIds: req.user.userId }
                ];
            }
        }

        const projects = await Project.find(filter)
            .populate("clientIds", "firstName lastName email phone profilePic")
            .populate("createdBy", "firstName lastName")
            .sort({ createdAt: -1 })
            .lean();

        const projectIds = projects.map(p => p._id);
        const payments = await Payment.find({
            projectId: { $in: projectIds }
        })
            .populate("userId", "firstName lastName email phone")
            .populate("reviewedBy", "firstName lastName")
            .populate({ path: "invoiceId", select: "invoiceNumber billType invoiceDate clientName clientPhone clientEmail clientGstin clientAddress projectId items subTotal gstRate gstAmount totalAmount paidAmount dueAmount notes", populate: { path: "projectId", select: "name" } })
            .sort({ createdAt: -1 })
            .lean();

        // Group payments by project
        const projectPaymentsMap = {};
        payments.forEach(pay => {
            const pid = pay.projectId?.toString();
            if (!projectPaymentsMap[pid]) {
                projectPaymentsMap[pid] = { approved: 0, pending: 0, count: 0, items: [] };
            }
            const decCredit = getPaymentProjectCredit(pay);
            if (pay.status === "approved") {
                projectPaymentsMap[pid].approved += decCredit;
            } else if (pay.status === "pending") {
                projectPaymentsMap[pid].pending += decCredit;
            }
            projectPaymentsMap[pid].count += 1;
            projectPaymentsMap[pid].items.push(decryptPaymentRecord(pay));
        });

        let totalValuation = 0;
        let totalReceived = 0;
        let totalDue = 0;
        let totalPendingApproval = 0;

        const enrichedProjects = projects.map(proj => {
            const pid = proj._id.toString();
            const payInfo = projectPaymentsMap[pid] || { approved: 0, pending: 0, count: 0, items: [] };
            const dealPrice = Number(decryptField(proj.price)) || 0;
            const received = payInfo.approved;
            const due = Math.max(0, dealPrice - received);

            totalValuation += dealPrice;
            totalReceived += received;
            totalDue += due;
            totalPendingApproval += payInfo.pending;

            let paymentStatus = "unpaid";
            if (dealPrice > 0) {
                if (received >= dealPrice) paymentStatus = "paid";
                else if (received > 0) paymentStatus = "partial";
            } else if (received > 0) {
                paymentStatus = "paid";
            }

            return {
                ...proj,
                price: dealPrice,
                receivedAmount: received,
                dueAmount: due,
                pendingApprovalAmount: payInfo.pending,
                paymentStatus,
                paymentsCount: payInfo.count,
                recentPayments: payInfo.items
            };
        });

        res.status(200).json({
            success: true,
            summary: {
                totalValuation,
                totalReceived,
                totalDue,
                totalPendingApproval,
                totalProjects: projects.length,
                fullyPaidProjects: enrichedProjects.filter(p => p.paymentStatus === "paid").length,
                partialProjects: enrichedProjects.filter(p => p.paymentStatus === "partial").length,
                unpaidProjects: enrichedProjects.filter(p => p.paymentStatus === "unpaid").length,
            },
            projects: enrichedProjects
        });
    } catch (error) {
        console.error("Error fetching project finances:", error);
        res.status(500).json({ message: "Failed to fetch project finances", success: false });
    }
};

// Get finances & payments for a specific client
export const getClientFinances = async (req, res) => {
    try {
        const { clientId } = req.params;
        const currentUserId = req.user.userId;
        const isSuperAdmin = req.user.role === "super_admin";
        const isAdmin = req.user.role === "admin";

        // Access check: super_admin, admin, permissions, or the client themselves
        if (!isSuperAdmin && !isAdmin && currentUserId !== clientId) {
            const hasPerm = (req.user.permissions || []).some(p =>
                ["MANAGE_PAYMENTS", "VIEW_ALL_PROJECTS", "CREATE_PROJECT"].includes(p)
            );
            if (!hasPerm) {
                return res.status(403).json({ success: false, message: "Unauthorized access to client finances" });
            }
        }

        // 1. Find all projects where this user is client (in clientIds or clientId)
        const projects = await Project.find({
            $or: [
                { clientIds: clientId },
                { clientId: clientId }
            ],
            isDeleted: false
        })
            .populate("createdBy", "firstName lastName")
            .populate("clientIds", "firstName lastName email profilePic")
            .sort({ createdAt: -1 })
            .lean();

        const projectIds = projects.map(p => p._id);

        // 2. Find all payments for this client: either userId === clientId OR projectId in client's projectIds
        const paymentFilter = projectIds.length > 0 
            ? { $or: [{ userId: clientId }, { projectId: { $in: projectIds } }] }
            : { userId: clientId };

        const payments = await Payment.find(paymentFilter)
            .populate("projectId", "name price receivedAmount status description")
            .populate("userId", "firstName lastName email phone address companyName profilePic")
            .populate("reviewedBy", "firstName lastName")
            .populate("companyId", "name address email phone logo")
            .populate({ path: "invoiceId", populate: { path: "projectId", select: "name" } })
            .sort({ createdAt: -1 })
            .lean();

        // 3. Map payments by project
        const projectPaymentsMap = {};
        payments.forEach(pay => {
            const pid = pay.projectId?._id?.toString() || pay.projectId?.toString();
            if (pid) {
                if (!projectPaymentsMap[pid]) {
                    projectPaymentsMap[pid] = { approved: 0, pending: 0, count: 0, items: [] };
                }
                const decCredit = getPaymentProjectCredit(pay);
                if (pay.status === "approved") {
                    projectPaymentsMap[pid].approved += decCredit;
                } else if (pay.status === "pending") {
                    projectPaymentsMap[pid].pending += decCredit;
                }
                projectPaymentsMap[pid].count += 1;
                projectPaymentsMap[pid].items.push(decryptPaymentRecord(pay));
            }
        });

        // 4. Enrich projects with finance calculations
        let totalValuation = 0;
        let totalReceived = 0;
        let totalDue = 0;
        let totalPendingApproval = 0;

        const enrichedProjects = projects.map(proj => {
            const pid = proj._id.toString();
            const payInfo = projectPaymentsMap[pid] || { approved: 0, pending: 0, count: 0, items: [] };
            const dealPrice = Number(decryptField(proj.price)) || 0;
            const received = payInfo.approved;
            const due = Math.max(0, dealPrice - received);

            totalValuation += dealPrice;
            totalReceived += received;
            totalDue += due;
            totalPendingApproval += payInfo.pending;

            let paymentStatus = "unpaid";
            if (dealPrice > 0) {
                if (received >= dealPrice) paymentStatus = "paid";
                else if (received > 0) paymentStatus = "partial";
            } else if (received > 0) {
                paymentStatus = "paid";
            }

            return {
                ...proj,
                price: dealPrice,
                receivedAmount: received,
                dueAmount: due,
                pendingApprovalAmount: payInfo.pending,
                paymentStatus,
                paymentsCount: payInfo.count,
                recentPayments: payInfo.items
            };
        });

        const decryptedPayments = payments.map(p => decryptPaymentRecord(p));

        res.status(200).json({
            success: true,
            summary: {
                totalValuation,
                totalReceived,
                totalDue,
                totalPendingApproval,
                totalProjects: projects.length,
                fullyPaidProjects: enrichedProjects.filter(p => p.paymentStatus === "paid").length,
                partialProjects: enrichedProjects.filter(p => p.paymentStatus === "partial").length,
                unpaidProjects: enrichedProjects.filter(p => p.paymentStatus === "unpaid").length,
            },
            projects: enrichedProjects,
            payments: decryptedPayments
        });
    } catch (error) {
        console.error("Error fetching client finances:", error);
        res.status(500).json({ success: false, message: "Failed to fetch client finances" });
    }
};
