import cron from "node-cron";
import User from "../models/UserSchema.js";
import Attendance from "../models/AttendanceSchema.js";
import Role from "../models/roleSchema.js";
import WorkShift from "../models/workShiftSchema.js";
import Holiday from "../models/HolidaySchema.js";
import LeaveApplication from "../models/LeaveApplicationSchema.js";
import { createNotification } from "../utills/notificationHelper.js";

const todayDateIST = () => {
    const now = new Date();
    const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
    return ist.toISOString().split("T")[0];
};

/**
 * 9:50 AM IST — Remind active employees who haven't punched in yet
 * (excluding week-off, holidays, and approved leaves).
 */
export const runPunchInReminder = async () => {
    try {
        const date = todayDateIST();
        const dayOfWeek = new Date(`${date}T12:00:00Z`).getUTCDay();

        const excludedRoles = await Role.find({ name: { $in: ["super_admin", "client", "Client"] } }).select("_id").lean();
        const excludedRoleIds = excludedRoles.map((r) => r._id);

        const userFilter = { isActive: true, isDeleted: { $ne: true } };
        if (excludedRoleIds.length > 0) userFilter.role = { $nin: excludedRoleIds };

        const [users, todayAttendances, approvedLeaves] = await Promise.all([
            User.find(userFilter).select("_id companyId workShift").lean(),
            Attendance.find({ date, checkIn: { $exists: true, $ne: null } }).select("userId").lean(),
            LeaveApplication.find({
                status: "approved",
                fromDate: { $lte: date },
                toDate: { $gte: date },
            }).select("userId").lean(),
        ]);

        const checkedInSet = new Set(todayAttendances.map((a) => String(a.userId)));
        const onLeaveSet = new Set(approvedLeaves.map((l) => String(l.userId)));
        const shiftCache = {};
        const holidayCache = {};
        const targetUserIds = [];

        for (const u of users) {
            const uid = String(u._id);
            if (checkedInSet.has(uid) || onLeaveSet.has(uid)) continue;

            let weekOff = [0, 6];
            if (u.workShift) {
                const sid = String(u.workShift);
                if (!shiftCache[sid]) {
                    shiftCache[sid] = await WorkShift.findById(sid).select("weekOff").lean();
                }
                if (shiftCache[sid]?.weekOff?.length) weekOff = shiftCache[sid].weekOff;
            }
            if (weekOff.includes(dayOfWeek)) continue;

            const cKey = u.companyId ? String(u.companyId) : "__global__";
            if (holidayCache[cKey] === undefined) {
                const holQuery = u.companyId
                    ? { date, $or: [{ companyId: u.companyId }, { companyId: null }] }
                    : { date, companyId: null };
                const hol = await Holiday.findOne(holQuery).select("_id").lean();
                holidayCache[cKey] = Boolean(hol);
            }
            if (holidayCache[cKey]) continue;

            targetUserIds.push(u._id);
        }

        if (targetUserIds.length > 0) {
            await createNotification({
                userId: targetUserIds,
                title: "⏰ Time to Punch In!",
                message: "Good morning! Please mark your attendance on WorkAstra before your shift starts.",
                type: "attendance",
                link: "/attendance",
            });
        }
        console.log(`[PunchInReminder] Sent to ${targetUserIds.length} employee(s) for ${date}.`);
    } catch (err) {
        console.error("Error in runPunchInReminder:", err);
    }
};

/**
 * 7:10 PM IST — Remind employees who punched in today and haven't punched out yet.
 */
export const runPunchOutReminder = async () => {
    try {
        const date = todayDateIST();
        const openRecords = await Attendance.find({
            date,
            checkIn: { $exists: true, $ne: null },
            $or: [{ checkOut: { $exists: false } }, { checkOut: null }],
        }).select("userId").lean();

        const targetUserIds = openRecords.map((r) => r.userId);
        if (targetUserIds.length > 0) {
            await createNotification({
                userId: targetUserIds,
                title: "🏠 Time to Punch Out!",
                message: "You are still checked in today. Please punch out on WorkAstra before leaving.",
                type: "attendance",
                link: "/attendance",
            });
        }
        console.log(`[PunchOutReminder] Sent to ${targetUserIds.length} employee(s) for ${date}.`);
    } catch (err) {
        console.error("Error in runPunchOutReminder:", err);
    }
};

const startAttendanceReminderCron = () => {
    // 9:50 AM IST daily
    cron.schedule("50 9 * * *", runPunchInReminder, { timezone: "Asia/Kolkata" });
    // 7:10 PM IST daily
    cron.schedule("10 19 * * *", runPunchOutReminder, { timezone: "Asia/Kolkata" });
    console.log("Attendance Reminder Cron initialized (09:50 AM & 07:10 PM IST).");
};

export default startAttendanceReminderCron;
