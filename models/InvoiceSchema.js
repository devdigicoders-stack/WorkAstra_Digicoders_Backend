import mongoose from "mongoose";

const invoiceItemSchema = new mongoose.Schema({
    description: { type: String, required: true, trim: true },
    qty:         { type: Number, required: true, default: 1, min: 0 },
    rate:        { type: Number, required: true, default: 0, min: 0 },
    amount:      { type: Number, required: true, default: 0, min: 0 },
}, { _id: false });

const partPaymentSchema = new mongoose.Schema({
    amount:      { type: Number, required: true, min: 0.01 },
    date:        { type: String, required: true }, // "YYYY-MM-DD"
    mode:        { type: String, enum: ["UPI", "Bank Transfer", "Cash", "Cheque", "Card", "Other"], default: "UPI" },
    referenceNo: { type: String, trim: true, default: "" },
    note:        { type: String, trim: true, default: "" },
    recordedBy:  { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    createdAt:   { type: Date, default: Date.now },
}, { _id: true });

const InvoiceSchema = new mongoose.Schema({
    companyId:     { type: mongoose.Schema.Types.ObjectId, ref: "Company", default: null },
    invoiceNumber: { type: String, required: true, trim: true },
    billType:      { type: String, enum: ["gst", "non_gst"], required: true },

    clientId:      { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    leadId:        { type: mongoose.Schema.Types.ObjectId, ref: "Lead", default: null },
    projectId:     { type: mongoose.Schema.Types.ObjectId, ref: "Project", default: null },
    quoteId:       { type: mongoose.Schema.Types.ObjectId, ref: "Quote", default: null },

    clientName:    { type: String, required: true, trim: true },
    clientPhone:   { type: String, trim: true, default: "" },
    clientEmail:   { type: String, trim: true, default: "" },
    clientAddress: { type: String, trim: true, default: "" },
    clientGstin:   { type: String, trim: true, default: "" },

    invoiceDate:   { type: String, required: true }, // "YYYY-MM-DD"
    dueDate:       { type: String, default: "" },

    items:         { type: [invoiceItemSchema], default: [] },
    subTotal:      { type: Number, default: 0 },
    gstRate:       { type: Number, default: 0 }, // e.g., 18 for GST, 0 for Non-GST
    gstAmount:     { type: Number, default: 0 },
    totalAmount:   { type: Number, default: 0 },

    payments:      { type: [partPaymentSchema], default: [] },
    paidAmount:    { type: Number, default: 0 },
    dueAmount:     { type: Number, default: 0 },

    status: {
        type: String,
        enum: ["unpaid", "partial", "paid", "cancelled"],
        default: "unpaid",
    },
    notes:         { type: String, trim: true, default: "" },
    isDeleted:     { type: Boolean, default: false },
    createdBy:     { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    updatedBy:     { type: mongoose.Schema.Types.ObjectId, ref: "User" },
}, { timestamps: true });

InvoiceSchema.index({ companyId: 1, invoiceNumber: 1 }, { unique: true });
InvoiceSchema.index({ companyId: 1, billType: 1, invoiceDate: -1 });
InvoiceSchema.index({ companyId: 1, status: 1 });

export default mongoose.model("Invoice", InvoiceSchema);
