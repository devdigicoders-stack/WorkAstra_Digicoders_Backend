import mongoose from "mongoose";

const WhatsAppTemplateSchema = new mongoose.Schema({
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: "Company", default: null },
    name: { type: String, required: true, trim: true }, // Meta approved template slug e.g. payment_reminder
    displayName: { type: String, required: true, trim: true },
    languageCode: { type: String, default: "en", trim: true },
    category: {
        type: String,
        enum: ["UTILITY", "MARKETING", "AUTHENTICATION"],
        default: "UTILITY",
    },
    approvalStatus: {
        type: String,
        enum: ["approved", "pending", "rejected"],
        default: "approved",
    },
    bodyText: { type: String, required: true, trim: true },
    variableLabels: [{ type: String, trim: true }],
    isActive: { type: Boolean, default: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
}, { timestamps: true });

WhatsAppTemplateSchema.index({ companyId: 1, name: 1, languageCode: 1 }, { unique: true });

export default mongoose.model("WhatsAppTemplate", WhatsAppTemplateSchema);
