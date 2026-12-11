import mongoose from "mongoose";

const ExpenseHeadSchema = new mongoose.Schema({
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: "Company", default: null },
    name:      { type: String, required: true, trim: true }, // e.g. "Lucknow Office Rent", "Ad Expense"
    category:  {
        type: String,
        enum: ["office_rent", "utility", "ads", "maintenance", "salary", "other"],
        default: "other",
    },
    isActive:  { type: Boolean, default: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
}, { timestamps: true });

ExpenseHeadSchema.index({ companyId: 1, name: 1 }, { unique: true });

export default mongoose.model("ExpenseHead", ExpenseHeadSchema);
