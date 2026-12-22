import mongoose from "mongoose";

const WhatsAppSettingsSchema = new mongoose.Schema({
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: "Company", default: null },
    provider: {
        type: String,
        enum: ["meta_cloud", "webhook"],
        default: "meta_cloud",
    },
    isEnabled: { type: Boolean, default: false },
    apiVersion: { type: String, default: "v20.0", trim: true },
    phoneNumberId: { type: String, default: "", trim: true },
    wabaId: { type: String, default: "", trim: true },
    accessToken: { type: String, default: "" }, // encrypted via cryptoHelper
    defaultCountryCode: { type: String, default: "91", trim: true },
    webhookUrl: { type: String, default: "", trim: true },
    webhookApiKey: { type: String, default: "" }, // encrypted via cryptoHelper
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
}, { timestamps: true });

WhatsAppSettingsSchema.index({ companyId: 1 }, { unique: true });

export default mongoose.model("WhatsAppSettings", WhatsAppSettingsSchema);
