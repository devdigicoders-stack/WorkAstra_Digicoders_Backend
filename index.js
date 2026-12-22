import express, { json } from 'express'
import path from 'path';
import { fileURLToPath } from 'url';
import connectdb from './config/db.js'
import cors from 'cors'
import CompanyRoute from './route/CompanyRoutes.js'
import DepartmentRoute from './route/DepartmentRoute.js'
import DesignationRoute from './route/DesignationRoute.js'
import EmployeeStatusRoute from './route/EmploymentStatusRoute.js'
import RoleRoute from './route/RoleRoutes.js'
import UserRoute from './route/UserRoute.js'
import WorkShiftRoute from './route/WorkShiftRoute.js'
import permissionRoute from './route/permissionRoute.js'
import AttendanceRoute from './route/AttendanceRoute.js'
import NotificationRoute from './route/NotificationRoute.js'
import HolidayRoute from './route/HolidayRoute.js'
import LeaveTypeRoute from './route/LeaveTypeRoute.js'
import LeaveRoute from './route/LeaveRoute.js'
import RegularizationRoute from './route/RegularizationRoute.js'
import PayrollRoute from './route/PayrollRoute.js'
import ProjectRoute from './route/ProjectRoute.js'
import TaskRoute from './route/TaskRoute.js'
import LeadRoute from './route/LeadRoute.js'
import QuoteRoute from './route/QuoteRoute.js'
import QuoteProfileRoute from './route/QuoteProfileRoute.js'
import InvoiceRoute from './route/InvoiceRoute.js'
import ExpenseRoute from './route/ExpenseRoute.js'
import WhatsAppRoute from './route/WhatsAppRoute.js'
import cookieParser from 'cookie-parser'
import { startScheduler } from './utills/scheduler.js'
import { ensureCompanyPins } from './utills/ensureCompanyPins.js'
import startAttendanceCron from './cron/attendanceCron.js'
import startWishesCron from './cron/wishesCron.js'
import startReminderCron from './cron/reminderCron.js'
import startPerformanceCron from './cron/performanceCron.js'
import startAttendanceReminderCron from './cron/attendanceReminderCron.js'
import PolicyRoute from './route/PolicyRoute.js'
import NdaRoute from './route/NdaRoute.js'
import OnboardingRoute from './route/OnboardingRoute.js'
import ComplaintRoute from './route/ComplaintRoute.js'
import TicketRoute from './route/TicketRoute.js'
import PaymentRoute from './route/PaymentRoute.js'
import AssetRoute from './route/AssetRoute.js'
import AssetTypeRoute from './route/AssetTypeRoute.js'
import MeetingRoute from "./route/MeetingRoute.js";
import SalesReportRoute from "./route/SalesReportRoute.js";
import BranchRoute from "./route/BranchRoute.js";
import ResignationRoute from './route/ResignationRoute.js'
import PerformanceRoute from './route/PerformanceRoute.js'
import PenaltyDateRoute from './route/penaltyDateRoute.js'

import EnvData from './config/EnvData.js'
const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "10mb" }))  // raised for lead batch imports (500 rows ~150kb each)
app.use(cookieParser())

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Serve uploads with CORS headers
app.use('/uploads', (req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
    if (req.method === 'OPTIONS') {
        return res.sendStatus(200);
    }
    next();
}, express.static(path.join(__dirname, 'uploads')));

const defaultOrigins = ["http://localhost:5173", "http://localhost:5174", "http://localhost:5175", "https://developmenthrms-frontend.vercel.app"];
const configuredOrigins = EnvData.CLIENT_URL ? EnvData.CLIENT_URL.split(",").map(o => o.trim()) : [];
const allowedOrigins = Array.from(new Set([...defaultOrigins, ...configuredOrigins]));

app.use(cors({
    origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin) || allowedOrigins.includes(origin.replace(/\/$/, ""))) {
            return callback(null, true);
        }
        callback(new Error("Not allowed by CORS"));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    credentials: true
}))

app.use('/api/company', CompanyRoute);
app.use("/api/permissions", permissionRoute);
app.use('/api/department', DepartmentRoute);
app.use('/api/designation', DesignationRoute);
app.use('/api/employment-status', EmployeeStatusRoute);
app.use('/api/role', RoleRoute);
app.use('/api/user', UserRoute);
app.use('/api/workshift', WorkShiftRoute);
app.use('/api/attendance', AttendanceRoute);
app.use('/api/notifications', NotificationRoute);
app.use('/api/holidays', HolidayRoute);
app.use('/api/leave-types', LeaveTypeRoute);
app.use('/api/leaves', LeaveRoute);
app.use('/api/regularization', RegularizationRoute);
app.use('/api/payroll', PayrollRoute);
app.use('/api/projects', ProjectRoute);
app.use('/api/tasks', TaskRoute);
app.use('/api/leads', LeadRoute);
app.use('/api/quotes', QuoteRoute);
app.use("/api/meetings", MeetingRoute);
app.use("/api/reports/sales", SalesReportRoute);
app.use("/api/assets", AssetRoute);
app.use("/api/asset-types", AssetTypeRoute);
app.use('/api/policies', PolicyRoute);
app.use('/api/nda', NdaRoute);
app.use('/api/onboarding', OnboardingRoute);
app.use('/api/complaints', ComplaintRoute);
app.use('/api/tickets', TicketRoute);
app.use('/api/payments', PaymentRoute);
app.use('/api/resignations', ResignationRoute);
app.use('/api/performance', PerformanceRoute);
app.use('/api/penalty-dates', PenaltyDateRoute);
app.use('/api/branches', BranchRoute);
app.use('/api/invoices', InvoiceRoute);
app.use('/api/expenses', ExpenseRoute);
app.use('/api/whatsapp', WhatsAppRoute);

app.get('/', (req, res) => {
    res.send("API is running")
})


app.use('/api/health', (req, res) => {
    res.send("API is working fine")
})





const server = app.listen(EnvData.PORT, async () => {
    await connectdb()
    await ensureCompanyPins()
    startScheduler()
    startAttendanceCron()
    startWishesCron()
    startReminderCron()
    startPerformanceCron()
    startAttendanceReminderCron()
    console.log(`Server is running on port ${EnvData.PORT}`)
})

server.timeout = 120000;          // 2 min — time for a single request to complete
server.keepAliveTimeout = 120000; // 2 min — keep socket alive between requests
server.headersTimeout = 125000;   // slightly above keepAliveTimeout