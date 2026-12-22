import mongoose from "mongoose";

const PaymentSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    companyId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Company"
    },
    projectId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Project",
        default: null
    },
    billType: {
        type: String,
        enum: ["gst", "non_gst"],
        default: "non_gst"
    },
    clientGstin: {
        type: String,
        trim: true,
        uppercase: true,
        default: ""
    },
    baseAmount: {
        type: mongoose.Schema.Types.Mixed,
        default: null
    },
    gstRate: {
        type: Number,
        default: 0
    },
    gstAmount: {
        type: mongoose.Schema.Types.Mixed,
        default: 0
    },
    amount: {
        type: mongoose.Schema.Types.Mixed,
        required: true
    },
    invoiceId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Invoice",
        default: null
    },
    transactionId: {
        type: String,
        required: true
    },
    remark: {
        type: String
    },
    screenshot: {
        url: { type: String, required: true },
        publicId: { type: String, required: true }
    },
    status: {
        type: String,
        enum: ["pending", "approved", "rejected"],
        default: "pending"
    },
    reviewedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User"
    },
    reviewedAt: {
        type: Date
    }
}, { timestamps: true });

const PaymentModel = mongoose.model("Payment", PaymentSchema);
export default PaymentModel;
