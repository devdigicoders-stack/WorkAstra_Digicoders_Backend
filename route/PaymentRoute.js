import express from "express";
import { protect, hasPermission } from "../middleware/authMiddleware.js";
import upload from "../middleware/multer.js";
import {
    updateUpiDetails,
    getUpiDetails,
    submitPayment,
    getMyPayments,
    getAllPayments,
    updatePaymentStatus,
    getProjectFinances,
    getClientFinances
} from "../controller/PaymentController.js";

const router = express.Router();

// Public / User routes
router.get("/upi", protect, hasPermission("SUBMIT_PAYMENT", "MANAGE_PAYMENTS", "VIEW_ALL_PROJECTS"), getUpiDetails);
router.post("/submit", protect, hasPermission("SUBMIT_PAYMENT"), upload.single("screenshot"), submitPayment);
router.get("/my", protect, hasPermission("SUBMIT_PAYMENT"), getMyPayments);

// Client-specific finances (accessible by client themselves or admins)
router.get("/client-finances/:clientId", protect, getClientFinances);

// Admin / Manager routes
router.post(
    "/upi-update",
    protect,
    hasPermission("MANAGE_PAYMENTS"),
    upload.fields([
        { name: "gstQrImage", maxCount: 1 },
        { name: "nonGstQrImage", maxCount: 1 },
    ]),
    updateUpiDetails
);
router.get("/all", protect, hasPermission("MANAGE_PAYMENTS"), getAllPayments);
router.get("/project-finances", protect, hasPermission("MANAGE_PAYMENTS", "VIEW_ALL_PROJECTS", "CREATE_PROJECT"), getProjectFinances);
router.put("/:id/status", protect, hasPermission("MANAGE_PAYMENTS"), updatePaymentStatus);

export default router;
