import express from "express";
import {
    createQuote,
    getAllQuotes,
    getQuotesByLead,
    getQuoteById,
    updateQuote,
    deleteQuote,
    getQuoteHTML,
    sendQuoteToCustomer,
    getQuoteSendDefaults,
    addQuoteFollowUp,
    updateQuoteFollowUp,
    getClientQuotes,
    uploadProposalPdf,
} from "../controller/quoteController.js";
import { protect } from "../middleware/authMiddleware.js";
import upload from "../middleware/multer.js";

const router = express.Router();

// Create a new quote
router.post("/", protect, createQuote);

// Upload a PDF proposal and attach to lead (supports multiple proposals per lead)
router.post("/upload-pdf", protect, upload.single("pdf"), uploadProposalPdf);

// Get all quotes for the company (tracker page)
router.get("/", protect, getAllQuotes);

// Get all quotes for a specific lead
router.get("/lead/:leadId", protect, getQuotesByLead);

// Get quotes / proposal for a specific client
router.get("/client/:clientId", protect, getClientQuotes);

// Get quote as HTML (print / Save as PDF in browser)
router.get("/:quoteId/html", protect, getQuoteHTML);

// Email templates / placeholders for send UI
router.get("/:quoteId/send-defaults", protect, getQuoteSendDefaults);

// Send quote email with PDF attachment
router.post("/:quoteId/send", protect, sendQuoteToCustomer);

// Follow-ups
router.post("/:quoteId/follow-ups", protect, addQuoteFollowUp);
router.patch("/:quoteId/follow-ups/:followUpId", protect, updateQuoteFollowUp);

// Get quote details by ID
router.get("/:quoteId", protect, getQuoteById);

// Update quote
router.patch("/:quoteId", protect, updateQuote);

// Delete quote
router.delete("/:quoteId", protect, deleteQuote);

export default router;
