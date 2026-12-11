import express from "express";
import { protect, hasPermission } from "../middleware/authMiddleware.js";
import {
    createInvoice,
    getInvoices,
    addPartPayment,
    getDueSummary,
    deleteInvoice,
} from "../controller/InvoiceController.js";

const router = express.Router();

router.get("/",                 protect, hasPermission("MANAGE_PAYMENTS", "VIEW_ALL_PROJECTS"), getInvoices);
router.get("/due-summary",      protect, hasPermission("MANAGE_PAYMENTS", "VIEW_ALL_PROJECTS"), getDueSummary);
router.post("/",                protect, hasPermission("MANAGE_PAYMENTS", "VIEW_ALL_PROJECTS"), createInvoice);
router.post("/:id/payments",    protect, hasPermission("MANAGE_PAYMENTS", "VIEW_ALL_PROJECTS"), addPartPayment);
router.delete("/:id",           protect, hasPermission("MANAGE_PAYMENTS"), deleteInvoice);

export default router;
