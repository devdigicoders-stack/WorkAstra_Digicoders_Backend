import mongoose from "mongoose";

const WhatsAppLogSchema = new mongoose.Schema({
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: "Company", default: null },
    clientId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    recipientName: { type: String, default: "", trim: true },
    recipientPhone: { type: String, required: true, trim: true },
    templateId: { type: mongoose.Schema.Types.ObjectId, ref: "WhatsAppTemplate", default: null },
    templateName: { type: String, default: "", trim: true },
    renderedMessage: { type: String, default: "" },
    variables: [{ type: String }],
    sendMode: {
        type: String,
        enum: ["meta_cloud", "webhook", "manual_wa_link"],
        default: "meta_cloud",
    },
    status: {
        type: String,
        enum: ["sent", "failed", "opened_wa_link"],
        default: "sent",
    },
    externalMessageId: { type: String, default: "" },
    errorMessage: { type: String, default: "" },
    sentBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    sentAt: { type: Date, default: Date.now },
}, { timestamps: true });

WhatsAppLogSchema.index({ companyId: 1, sentAt: -1 });
WhatsAppLogSchema.index({ clientId: 1, sentAt: -1 });

export default mongoose.model("WhatsAppLog", WhatsAppLogSchema);
