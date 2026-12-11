import express from "express";
import { protect, hasPermission } from "../middleware/authMiddleware.js";
import {
    getExpenseHeads,
    createExpenseHead,
    createExpense,
    deleteExpense,
    getProfitAndLoss,
} from "../controller/ExpenseController.js";

const router = express.Router();

router.get("/heads",  protect, hasPermission("MANAGE_PAYMENTS", "MANAGE_PAYROLL"), getExpenseHeads);
router.post("/heads", protect, hasPermission("MANAGE_PAYMENTS", "MANAGE_PAYROLL"), createExpenseHead);
router.get("/pnl",    protect, hasPermission("MANAGE_PAYMENTS", "MANAGE_PAYROLL"), getProfitAndLoss);
router.post("/",      protect, hasPermission("MANAGE_PAYMENTS", "MANAGE_PAYROLL"), createExpense);
router.delete("/:id", protect, hasPermission("MANAGE_PAYMENTS", "MANAGE_PAYROLL"), deleteExpense);

export default router;
