import PayrollRun from "../models/PayrollRunSchema.js";
import SalaryStructure from "../models/SalaryStructureSchema.js";
import Attendance from "../models/AttendanceSchema.js";
import LeaveApplication from "../models/LeaveApplicationSchema.js";
import LeaveType from "../models/leaveTypeSchema.js";
import User from "../models/UserSchema.js";
import Role from "../models/roleSchema.js";
import Holiday from "../models/HolidaySchema.js";
import PenaltyDate from "../models/PenaltyDateSchema.js";
import { createNotification } from "../utills/notificationHelper.js";
import { getSubordinateIds } from "../utills/hierarchyHelper.js";
import jwt from "jsonwebtoken";
import { encryptField, decryptField, encryptPayrollRecord, decryptPayrollRecord, maskPayrollRecord, decryptSalaryStructure } from "../utills/cryptoHelper.js";

// Verify if request includes an authenticated payroll unlock token
const isPayrollTokenValid = (req) => {
    const token = req.headers["x-payroll-token"];
    if (!token) return false;
    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET || "Tom_and_Jerry");
        return !!decoded?.unlocked;
    } catch {
        return false;
    }
};

// Count total working days in a month (excluding weekends + holidays)
const getWorkingDays = async (month, companyId, weekOff = [0, 6]) => {
    const [year, mon] = month.split("-").map(Number);
    const daysInMonth = new Date(year, mon, 0).getDate();
    const holidays = await Holiday.find({
        companyId,
        date: { $regex: `^${month}` },
    }).select("date").lean();
    const holidaySet = new Set(holidays.map(h => h.date));

    let count = 0;
    for (let d = 1; d <= daysInMonth; d++) {
        const dateStr = `${month}-${String(d).padStart(2, "0")}`;
        const dow = new Date(dateStr).getDay();
        if (!weekOff.includes(dow) && !holidaySet.has(dateStr)) count++;
    }
    return count;
};

// POST /api/payroll/run  — generate payroll for a month (all or one employee)
export const generatePayroll = async (req, res) => {
    try {
        const { month, userId: targetUserId } = req.body;
        if (!month) return res.status(400).json({ message: "month is required (YYYY-MM)", success: false });

        // Prevent generating payroll for future months
        const currentMonth = new Date().toISOString().slice(0, 7); // Gets "YYYY-MM" format
        if (month > currentMonth) {
            return res.status(400).json({ message: "Cannot generate payroll for future months. Please select a valid past or current month.", success: false });
        }

        const reqUser = await User.findById(req.user.userId).select("companyId role").populate("role", "name");
        
        // Fetch employees to process
        const userFilter = { isActive: true };
        if (reqUser.role?.name !== "super_admin") {
            userFilter.companyId = reqUser.companyId;
        }
        if (targetUserId) userFilter._id = targetUserId;
        const employees = await User.find(userFilter).select("_id workShift companyId joiningDate").lean();

        if (employees.length === 0) {
            return res.status(200).json({ generated: 0, skipped: 0, errors: [], message: "No active employees found for this company", success: true });
        }

        const results = { generated: 0, skipped: 0, errors: [] };

        for (const emp of employees) {
            try {
                // Skip if employee hasn't joined yet in this month
                if (emp.joiningDate) {
                    const joinMonth = new Date(emp.joiningDate).toISOString().slice(0, 7);
                    if (joinMonth > month) {
                        results.skipped++;
                        results.skippedReasons = results.skippedReasons || [];
                        results.skippedReasons.push({ userId: emp._id, reason: "Employee joined after this month" });
                        continue;
                    }
                }
                // Check if already generated
                const existing = await PayrollRun.findOne({ userId: emp._id, month });
                if (existing) { 
                    if (existing.status === "paid") {
                        // Skip if already paid
                        results.skipped++; 
                        results.skippedReasons = results.skippedReasons || [];
                        results.skippedReasons.push({ userId: emp._id, reason: "Payroll already paid" });
                        continue; 
                    } else {
                        // If draft or approved, delete the existing one to regenerate
                        await PayrollRun.deleteOne({ _id: existing._id });
                    }
                }

                // Get active salary structure (latest effective)
                const rawStructure = await SalaryStructure.findOne({ userId: emp._id, isActive: true }).sort({ effectiveFrom: -1, createdAt: -1 });
                if (!rawStructure) { results.skipped++; results.skippedReasons = results.skippedReasons || []; results.skippedReasons.push({ userId: emp._id, reason: "No active salary structure" }); continue; }
                const structure = decryptSalaryStructure(rawStructure);

                // Get week-off from work shift
                const WorkShift = (await import("../models/workShiftSchema.js")).default;
                const shift = emp.workShift ? await WorkShift.findById(emp.workShift).select("weekOff").lean() : null;
                const weekOff = shift?.weekOff || [0, 6];

                const totalWorkingDays = await getWorkingDays(month, emp.companyId, weekOff);
                if (!totalWorkingDays || totalWorkingDays === 0) { results.skipped++; continue; }

                // Get attendance for the month
                const attendanceRecords = await Attendance.find({
                    userId: emp._id,
                    date: { $regex: `^${month}` },
                }).lean();

                const presentStatuses = ["present", "late", "early-leave", "regularized"];
                let presentDays = 0, absentDays = 0, halfDays = 0;

                attendanceRecords.forEach(r => {
                    if (r.status === "half-day") halfDays++;
                    else if (presentStatuses.includes(r.status)) presentDays++;
                    else if (r.status === "absent") absentDays++;
                });

                // Get paid leave days for the month
                const paidLeaveTypes = await LeaveType.find({ companyId: emp.companyId, isPaid: true }).select("_id").lean();
                const paidLeaveTypeIds = paidLeaveTypes.map(l => l._id.toString());

                const approvedLeaves = await LeaveApplication.find({
                    userId: emp._id,
                    status: "approved",
                    fromDate: { $lte: `${month}-31` },
                    toDate:   { $gte: `${month}-01` },
                }).populate("leaveTypeId", "isPaid").lean();

                // Company policy: 1 Paid Leave per month for every employee
                let approvedPaidLeaveDays = 0;
                approvedLeaves.forEach(l => {
                    if (l.leaveTypeId?.isPaid) approvedPaidLeaveDays += l.days;
                });
                const paidLeaveDays = Math.max(1, Math.min(1, approvedPaidLeaveDays || 1));

                // Calculate Absent Days consistently so that (Present + Half + Absent) does not exceed Working Days
                let calculatedAbsent = totalWorkingDays - presentDays - halfDays;
                if (calculatedAbsent < 0) calculatedAbsent = 0; // In case of overtime on weekends

                // LOP = absent days not covered by paid leave
                const effectivePaidLeave = Math.min(paidLeaveDays, calculatedAbsent);
                let lopDays = parseFloat((Math.max(0, calculatedAbsent - effectivePaidLeave) + (halfDays * 0.5)).toFixed(2));

                // Cap LOP days to total working days to prevent negative salaries from over-attendance
                if (lopDays > totalWorkingDays) {
                    lopDays = totalWorkingDays;
                }
                
                // Override the raw absentDays for saving into the DB so the payslip looks consistent
                absentDays = calculatedAbsent;

                // METHOD 1: Calendar Days (30/31) — Industry Standard
                // Per day salary divided by total calendar days in the month (not working days)
                const [yr, mn] = month.split("-").map(Number);
                const calendarDays = new Date(yr, mn, 0).getDate(); // 28/29/30/31

                // Compute salary components: priority -> grossEarnings > ctc > basic
                const grossForCalc = structure.grossEarnings > 0 
                    ? structure.grossEarnings 
                    : (structure.ctc > 0 ? structure.ctc : structure.basic);
                const perDaySalary = grossForCalc / calendarDays;  // ÷ 30 or 31
                
                let lopDeduction = parseFloat((lopDays * perDaySalary).toFixed(2));

                // === PENALTY DATE LOGIC ===
                // Fetch penalty dates for this month
                const penaltyDates = await PenaltyDate.find({
                    date: { $regex: `^${month}` },
                    $or: [{ companyId: emp.companyId }, { companyId: null }]
                }).lean();

                let penaltyDeduction = 0;
                for (const pd of penaltyDates) {
                    // Check if employee was absent (no attendance) on this penalty date
                    const attOnDate = await Attendance.findOne({ userId: emp._id, date: pd.date }).lean();
                    const wasAbsent = !attOnDate || attOnDate.status === "absent";
                    if (!wasAbsent) continue; // Present ya half-day — no penalty

                    // Check if employee had an approved PAID leave on this date
                    const hasPaidLeave = approvedLeaves.some(l => {
                        if (!l.leaveTypeId?.isPaid) return false;
                        return l.fromDate <= pd.date && l.toDate >= pd.date;
                    });
                    if (hasPaidLeave) continue; // Paid leave approved — no penalty

                    // Apply penalty: (multiplier - 1) extra days deducted (1 already counted in LOP)
                    const extraDays = pd.penaltyMultiplier - 1;
                    penaltyDeduction += parseFloat((extraDays * perDaySalary).toFixed(2));
                }

                if (penaltyDeduction > 0) {
                    lopDeduction = parseFloat((lopDeduction + penaltyDeduction).toFixed(2));
                }
                // === END PENALTY DATE LOGIC ===

                const baseBasic = (structure.components && structure.components.length > 0)
                    ? structure.basic
                    : (structure.grossEarnings > 0 ? structure.grossEarnings : (structure.ctc > 0 ? structure.ctc : structure.basic));

                // Build component list with resolved amounts
                const components = [
                    { name: "Basic", type: "earning", amount: baseBasic },
                    ...(structure.components || []).map(c => ({
                        name: c.name,
                        type: c.type,
                        amount: c.calcType === "percentage"
                            ? parseFloat(((c.value / 100) * baseBasic).toFixed(2))
                            : c.value,
                    })),
                ];

                if (lopDeduction > 0) {
                    components.push({ name: "Loss of Pay (LOP)", type: "deduction", amount: lopDeduction });
                }

                const grossEarnings = components.filter(c => c.type === "earning").reduce((s, c) => s + c.amount, 0);
                const totalDeductions = components.filter(c => c.type === "deduction").reduce((s, c) => s + c.amount, 0);
                const netSalary = parseFloat((grossEarnings - totalDeductions).toFixed(2));

                await PayrollRun.create({
                    userId: emp._id,
                    companyId: emp.companyId,
                    salaryStructureId: structure._id,
                    month,
                    totalWorkingDays,
                    presentDays,
                    absentDays: calculatedAbsent,
                    halfDays,
                    paidLeaveDays: effectivePaidLeave,
                    lopDays,
                    components: components.map(c => ({ ...c, amount: encryptField(c.amount) })),
                    grossEarnings: encryptField(parseFloat(grossEarnings.toFixed(2))),
                    totalDeductions: encryptField(parseFloat(totalDeductions.toFixed(2))),
                    lopDeduction: encryptField(lopDeduction),
                    netSalary: encryptField(netSalary),
                    status: "draft",
                    createdBy: req.user.userId,
                });

                results.generated++;
            } catch (e) {
                results.errors.push({ userId: emp._id, error: e.message });
            }
        }

        const msg = results.generated === 0 && results.skipped > 0
            ? `Payroll skipped for all ${results.skipped} employee(s). Ensure salary structures are defined.`
            : `Payroll generated: ${results.generated} record(s)${results.skipped > 0 ? `, ${results.skipped} skipped` : ""}`;

        res.status(200).json({ ...results, message: msg, success: true });
    } catch (err) {
        res.status(500).json({ message: err.message, success: false });
    }
};

// GET /api/payroll/run?month=2025-06
export const getPayrollRuns = async (req, res) => {
    try {
        const { month, status, userId, companyId, downloadStatus } = req.query;
        const reqUser = await User.findById(req.user.userId).select("companyId role").populate("role", "name");
        const filter = {};

        if (reqUser.role?.name === "super_admin") {
            // Super Admin sees all payroll records
            if (companyId) {
                const companyUserIds = await User.find({ companyId }).distinct("_id");
                filter.$or = [
                    { companyId: companyId },
                    { userId: { $in: companyUserIds } }
                ];
            }
        } else {
            // Hierarchy filter: Admin B1 sees only B1's team payroll
            // Admin B2's team payroll is NOT visible to Admin B1
            const allowedIds = await getSubordinateIds(req.user.userId);
            if (companyId) {
                const companyUserIds = await User.find({ companyId }).distinct("_id");
                const allowedSet = new Set(allowedIds.map(String));
                const filteredCompanyIds = companyUserIds.filter(id => allowedSet.has(String(id)));
                filter.userId = { $in: filteredCompanyIds };
            } else {
                filter.userId = { $in: allowedIds };
            }
        }

        if (userId) {
            if (filter.userId && filter.userId.$in) {
                if (filter.userId.$in.map(String).includes(String(userId))) {
                    filter.userId = userId;
                }
            } else {
                filter.userId = userId;
            }
        }

        if (month) filter.month = month;
        if (status) filter.status = status;
        if (downloadStatus === "any") {
            filter.downloadStatus = { $in: ["requested", "approved", "rejected"] };
        } else if (downloadStatus) {
            filter.downloadStatus = downloadStatus;
        }

        const runs = await PayrollRun.find(filter)
            .populate({
                path: "userId",
                select: "firstName lastName employeeCode profilePic joiningDate department designation address companyId",
                populate: [
                    { path: "department", select: "name" },
                    { path: "designation", select: "name" },
                    { path: "companyId", select: "name logo" },
                ],
            })
            .populate("companyId", "name logo")
            .populate("approvedBy", "firstName lastName")
            .sort({ month: -1, createdAt: -1 });

        const verified = isPayrollTokenValid(req);
        const formattedRuns = runs.map(run => verified ? decryptPayrollRecord(run) : maskPayrollRecord(run));

        res.status(200).json({ runs: formattedRuns, isLocked: !verified, success: true });
    } catch (err) {
        res.status(500).json({ message: err.message, success: false });
    }
};

// GET /api/payroll/my?month=2025-06  — employee sees own payslips (or admin recent runs)
export const getMyPayslips = async (req, res) => {
    try {
        const { month } = req.query;
        const reqUser = await User.findById(req.user.userId).select("companyId role").populate("role", "name");
        const isSuperAdmin = reqUser?.role?.name === "super_admin" || req.user.role === "super_admin";
        const isAdmin = isSuperAdmin || reqUser?.role?.name === "admin" || req.user.role === "admin";

        let filter = {};
        if (month) filter.month = month;

        if (isAdmin) {
            // Check if admin has personal payslips
            const myCount = await PayrollRun.countDocuments({ userId: req.user.userId });
            if (myCount > 0) {
                filter.userId = req.user.userId;
                filter.status = { $in: ["approved", "paid"] };
            } else {
                // Admin sees recent company/team payroll runs
                if (!isSuperAdmin) {
                    const allowedIds = await getSubordinateIds(req.user.userId);
                    filter.userId = { $in: allowedIds };
                }
            }
        } else {
            // Employees should only see approved or paid payslips (not drafts)
            filter.userId = req.user.userId;
            filter.status = { $in: ["approved", "paid"] };
        }

        const runs = await PayrollRun.find(filter)
            .populate({
                path: "userId",
                select: "firstName lastName employeeCode profilePic joiningDate department designation address",
                populate: [
                    { path: "department", select: "name" },
                    { path: "designation", select: "name" },
                ],
            })
            .populate("salaryStructureId", "ctc basic")
            .populate("approvedBy", "firstName lastName")
            .sort({ month: -1, createdAt: -1 });

        const verified = isPayrollTokenValid(req);
        const formattedRuns = runs.map(run => {
            const isSelf = String(run.userId?._id || run.userId) === String(req.user.userId);
            if (isSelf || verified) {
                return decryptPayrollRecord(run);
            }
            return maskPayrollRecord(run);
        });

        res.status(200).json({ runs: formattedRuns, payslips: formattedRuns, isLocked: !verified, success: true });
    } catch (err) {
        res.status(500).json({ message: err.message, success: false });
    }
};

// PATCH /api/payroll/run/:id/approve
export const approvePayroll = async (req, res) => {
    try {
        const run = await PayrollRun.findById(req.params.id);
        if (!run) return res.status(404).json({ message: "Payroll record not found", success: false });
        if (run.status !== "draft") return res.status(400).json({ message: "Only draft payroll can be approved", success: false });

        run.status = "approved";
        run.approvedBy = req.user.userId;
        run.approvedAt = new Date();
        run.updatedBy = req.user.userId;
        await run.save();

        await createNotification({
            userId: run.userId,
            title: "Payslip Approved ✅",
            message: `Your payslip for ${run.month} has been approved. Net salary: ₹${run.netSalary.toLocaleString("en-IN")}.`,
            type: "user", link: "/payroll", createdBy: req.user.userId,
        });

        res.status(200).json({ message: "Payroll approved", success: true });
    } catch (err) {
        res.status(500).json({ message: err.message, success: false });
    }
};

// PATCH /api/payroll/run/bulk-approve  — approve all drafts for a month
export const bulkApprovePayroll = async (req, res) => {
    try {
        const { month } = req.body;
        if (!month) return res.status(400).json({ message: "month is required", success: false });

        const reqUser = await User.findById(req.user.userId).select("companyId role").populate("role", "name");
        let matchFilter = { month, status: "draft" };

        if (reqUser.role?.name !== "super_admin") {
            // Hierarchy filter: only approve payroll of own subordinates
            const allowedIds = await getSubordinateIds(req.user.userId);
            matchFilter.userId = { $in: allowedIds };
        }

        const result = await PayrollRun.updateMany(
            matchFilter,
            { $set: { status: "approved", approvedBy: req.user.userId, approvedAt: new Date(), updatedBy: req.user.userId } }
        );

        res.status(200).json({ updated: result.modifiedCount, message: `${result.modifiedCount} payroll records approved`, success: true });
    } catch (err) {
        res.status(500).json({ message: err.message, success: false });
    }
};

// PATCH /api/payroll/run/:id/mark-paid
export const markPayrollPaid = async (req, res) => {
    try {
        const run = await PayrollRun.findById(req.params.id);
        if (!run) return res.status(404).json({ message: "Payroll record not found", success: false });
        if (run.status !== "approved") return res.status(400).json({ message: "Only approved payroll can be marked as paid", success: false });

        run.status = "paid";
        run.paidAt = new Date();
        run.updatedBy = req.user.userId;
        await run.save();

        await createNotification({
            userId: run.userId,
            title: "Salary Credited 💰",
            message: `Your salary of ₹${run.netSalary.toLocaleString("en-IN")} for ${run.month} has been processed.`,
            type: "user", link: "/payroll", createdBy: req.user.userId,
        });

        res.status(200).json({ message: "Payroll marked as paid", success: true });
    } catch (err) {
        res.status(500).json({ message: err.message, success: false });
    }
};

// PATCH /api/payroll/run/bulk-mark-paid
export const bulkMarkPaid = async (req, res) => {
    try {
        const { month } = req.body;
        if (!month) return res.status(400).json({ message: "month is required", success: false });

        const reqUser = await User.findById(req.user.userId).select("companyId role").populate("role", "name");
        let matchFilter = { month, status: "approved" };

        if (reqUser.role?.name !== "super_admin") {
            // Hierarchy filter: only mark paid for own subordinates' payroll
            const allowedIds = await getSubordinateIds(req.user.userId);
            matchFilter.userId = { $in: allowedIds };
        }

        const result = await PayrollRun.updateMany(
            matchFilter,
            { $set: { status: "paid", paidAt: new Date(), updatedBy: req.user.userId } }
        );

        res.status(200).json({ updated: result.modifiedCount, message: `${result.modifiedCount} payroll records marked as paid`, success: true });
    } catch (err) {
        res.status(500).json({ message: err.message, success: false });
    }
};

// DELETE /api/payroll/run/:id  — delete draft only
export const deletePayrollRun = async (req, res) => {
    try {
        const run = await PayrollRun.findById(req.params.id);
        if (!run) return res.status(404).json({ message: "Payroll record not found", success: false });
        if (run.status !== "draft") return res.status(400).json({ message: "Only draft payroll can be deleted", success: false });
        await run.deleteOne();
        res.status(200).json({ message: "Payroll record deleted", success: true });
    } catch (err) {
        res.status(500).json({ message: err.message, success: false });
    }
};

// GET /api/payroll/summary?month=2025-06  — aggregate stats
export const getPayrollSummary = async (req, res) => {
    try {
        const { month, companyId } = req.query;
        if (!month) return res.status(400).json({ message: "month is required", success: false });

        const reqUser = await User.findById(req.user.userId).select("companyId role").populate("role", "name");
        const filter = { month };

        if (reqUser.role?.name === "super_admin") {
            // Super Admin: sees all payroll summary
            if (companyId) {
                const companyUserIds = await User.find({ companyId }).distinct("_id");
                filter.$or = [
                    { companyId: companyId },
                    { userId: { $in: companyUserIds } }
                ];
            }
        } else {
            // Hierarchy filter: Admin B1 gets summary of only B1's team
            // Admin B2's team payroll is NOT counted in B1's summary
            const allowedIds = await getSubordinateIds(req.user.userId);
            if (companyId) {
                const companyUserIds = await User.find({ companyId }).distinct("_id");
                const allowedSet = new Set(allowedIds.map(String));
                const filteredCompanyIds = companyUserIds.filter(id => allowedSet.has(String(id)));
                filter.userId = { $in: filteredCompanyIds };
            } else {
                filter.userId = { $in: allowedIds };
            }
        }

        const runs = await PayrollRun.find(filter).lean();
        const decryptedRuns = runs.map(r => decryptPayrollRecord(r));
        const verified = isPayrollTokenValid(req);

        const totalGross = parseFloat(decryptedRuns.reduce((s, r) => s + (Number(r.grossEarnings) || 0), 0).toFixed(2));
        const totalDeductions = parseFloat(decryptedRuns.reduce((s, r) => s + (Number(r.totalDeductions) || 0), 0).toFixed(2));
        const totalNet = parseFloat(decryptedRuns.reduce((s, r) => s + (Number(r.netSalary) || 0), 0).toFixed(2));

        const summary = {
            total: runs.length,
            draft: runs.filter(r => r.status === "draft").length,
            approved: runs.filter(r => r.status === "approved").length,
            paid: runs.filter(r => r.status === "paid").length,
            pending: runs.filter(r => r.status !== "paid").length,
            totalGross: verified ? totalGross : "••••••",
            totalDeductions: verified ? totalDeductions : "••••••",
            totalNet: verified ? totalNet : "••••••",
            isLocked: !verified,
        };

        res.status(200).json({ summary, success: true });
    } catch (err) {
        res.status(500).json({ message: err.message, success: false });
    }
};

// PATCH /api/payroll/run/:id/adjustment  — manual adjustment
export const addManualAdjustment = async (req, res) => {
    try {
        const { name, type, amount } = req.body;
        if (!name || !type || !amount) {
            return res.status(400).json({ message: "Name, type, and amount are required", success: false });
        }
        
        const numAmount = parseFloat(Number(amount).toFixed(2));
        if (numAmount <= 0) {
            return res.status(400).json({ message: "Amount must be greater than zero", success: false });
        }

        const run = await PayrollRun.findById(req.params.id);
        if (!run) return res.status(404).json({ message: "Payroll record not found", success: false });
        if (run.status !== "draft") return res.status(400).json({ message: "Only draft payroll can be manually adjusted", success: false });

        const decryptedComponents = (run.components || []).map(c => ({
            name: c.name,
            type: c.type,
            amount: Number(decryptField(c.amount)) || 0
        }));

        decryptedComponents.push({
            name,
            type, // "earning" or "deduction"
            amount: numAmount
        });

        // Recalculate totals
        const grossEarnings = decryptedComponents.filter(c => c.type === "earning").reduce((s, c) => s + c.amount, 0);
        const totalDeductions = decryptedComponents.filter(c => c.type === "deduction").reduce((s, c) => s + c.amount, 0);
        const netSalary = parseFloat((grossEarnings - totalDeductions).toFixed(2));
        
        run.components = decryptedComponents.map(c => ({ ...c, amount: encryptField(c.amount) }));
        run.grossEarnings = encryptField(parseFloat(grossEarnings.toFixed(2)));
        run.totalDeductions = encryptField(parseFloat(totalDeductions.toFixed(2)));
        run.netSalary = encryptField(netSalary);
        run.updatedBy = req.user.userId;

        await run.save();
        res.status(200).json({ message: "Adjustment added successfully", success: true });
    } catch (err) {
        res.status(500).json({ message: err.message, success: false });
    }
};

// POST /api/payroll/run/:id/request-download — employee requests clean payslip download
export const requestPayslipDownload = async (req, res) => {
    try {
        const run = await PayrollRun.findOne({ _id: req.params.id, userId: req.user.userId });
        if (!run) return res.status(404).json({ message: "Payslip not found", success: false });
        if (run.status === "draft") {
            return res.status(400).json({ message: "Cannot request download for draft payslip", success: false });
        }
        if (run.downloadStatus === "approved") {
            return res.status(200).json({ message: "Payslip download is already approved", downloadStatus: "approved", success: true });
        }

        run.downloadStatus = "requested";
        run.downloadRequestedAt = new Date();
        run.updatedBy = req.user.userId;
        await run.save();

        const reqUser = await User.findById(req.user.userId).select("firstName lastName companyId");
        const adminRoles = await Role.find({ name: { $in: ["super_admin", "admin", "HR Executive"] } }).select("_id").lean();
        const admins = await User.find({
            role: { $in: adminRoles.map(r => r._id) },
            companyId: reqUser?.companyId || run.companyId,
            isActive: true,
        }).select("_id").lean();

        if (admins.length > 0) {
            await createNotification({
                userId: admins.map(a => a._id),
                title: "Payslip Download Request",
                message: `${reqUser?.firstName || "An employee"} ${reqUser?.lastName || ""} requested approval to download salary slip (${run.month}).`,
                type: "payroll",
                link: "/payroll",
                createdBy: req.user.userId,
            });
        }

        res.status(200).json({ message: "Download approval request sent to Admin/HR", downloadStatus: "requested", success: true });
    } catch (err) {
        res.status(500).json({ message: err.message, success: false });
    }
};

// PATCH /api/payroll/run/:id/approve-download — admin approves clean payslip download
export const approvePayslipDownload = async (req, res) => {
    try {
        const run = await PayrollRun.findById(req.params.id);
        if (!run) return res.status(404).json({ message: "Payslip not found", success: false });

        run.downloadStatus = "approved";
        run.downloadApprovedBy = req.user.userId;
        run.downloadApprovedAt = new Date();
        run.updatedBy = req.user.userId;
        await run.save();

        await createNotification({
            userId: run.userId,
            title: "Salary Slip Approved for Download",
            message: `Your salary slip for ${run.month} is now approved for clean download.`,
            type: "payroll",
            link: "/payroll",
            createdBy: req.user.userId,
        });

        res.status(200).json({ message: "Payslip download approved", downloadStatus: "approved", success: true });
    } catch (err) {
        res.status(500).json({ message: err.message, success: false });
    }
};

// PATCH /api/payroll/run/:id/reject-download — admin rejects payslip download request
export const rejectPayslipDownload = async (req, res) => {
    try {
        const run = await PayrollRun.findById(req.params.id);
        if (!run) return res.status(404).json({ message: "Payslip not found", success: false });

        run.downloadStatus = "rejected";
        run.updatedBy = req.user.userId;
        await run.save();

        res.status(200).json({ message: "Payslip download request rejected", downloadStatus: "rejected", success: true });
    } catch (err) {
        res.status(500).json({ message: err.message, success: false });
    }
};
