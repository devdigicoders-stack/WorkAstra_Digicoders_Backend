import mongoose from "mongoose";

const SystemSettingsSchema = new mongoose.Schema({
    upiDetails: {
        upiId: { type: String },
        payeeName: { type: String },
        bankName: { type: String, default: "" },
        accountNumber: { type: String, default: "" },
        ifscCode: { type: String, default: "" },
        qrImage: {
            url: { type: String, default: "" },
            publicId: { type: String, default: "" },
        },
    },
    gstUpiDetails: {
        upiId: { type: String, default: "" },
        payeeName: { type: String, default: "" },
        bankName: { type: String, default: "" },
        accountNumber: { type: String, default: "" },
        ifscCode: { type: String, default: "" },
        qrImage: {
            url: { type: String, default: "" },
            publicId: { type: String, default: "" },
        },
        gstRate: { type: Number, default: 18, min: 0, max: 100 }
    },
    nonGstUpiDetails: {
        upiId: { type: String, default: "" },
        payeeName: { type: String, default: "" },
        bankName: { type: String, default: "" },
        accountNumber: { type: String, default: "" },
        ifscCode: { type: String, default: "" },
        qrImage: {
            url: { type: String, default: "" },
            publicId: { type: String, default: "" },
        },
    },
    updatedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User"
    }
}, { timestamps: true });

const SystemSettingsModel = mongoose.model("SystemSettings", SystemSettingsSchema);
export default SystemSettingsModel;
