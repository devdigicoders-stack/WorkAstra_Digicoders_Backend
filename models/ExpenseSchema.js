import mongoose from "mongoose";

const ExpenseSchema = new mongoose.Schema({
    companyId:   { type: mongoose.Schema.Types.ObjectId, ref: "Company", default: null },
    headId:      { type: mongoose.Schema.Types.ObjectId, ref: "ExpenseHead", default: null },
    headName:    { type: String, required: true, trim: true },
    category:    {
        type: String,
        enum: ["office_rent", "utility", "ads", "maintenance", "other"],
        default: "other",
    },
    amount:      { type: Number, required: true, min: 0.01 },
    date:        { type: String, required: true }, // "YYYY-MM-DD" (default today, editable back/future)
    paymentMode: { type: String, enum: ["UPI", "Bank Transfer", "Cash", "Cheque", "Card", "Other"], default: "UPI" },
    referenceNo: { type: String, trim: true, default: "" },
    note:        { type: String, trim: true, default: "" },
    isDeleted:   { type: Boolean, default: false },
    createdBy:   { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    updatedBy:   { type: mongoose.Schema.Types.ObjectId, ref: "User" },
}, { timestamps: true });

ExpenseSchema.index({ companyId: 1, date: -1 });
ExpenseSchema.index({ companyId: 1, headId: 1 });

export default mongoose.model("Expense", ExpenseSchema);
