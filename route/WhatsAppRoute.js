import express from "express";
import { protect } from "../middleware/authMiddleware.js";
import {
    requireAdminOrSuperAdmin,
    getOutreachClients,
    getWhatsAppSettings,
    updateWhatsAppSettings,
    getWhatsAppTemplates,
    createWhatsAppTemplate,
    updateWhatsAppTemplate,
    deleteWhatsAppTemplate,
    sendWhatsAppMessage,
    logManualWhatsAppOpen,
    getWhatsAppLogs,
} from "../controller/WhatsAppController.js";

const router = express.Router();

router.use(protect, requireAdminOrSuperAdmin);

router.get("/clients", getOutreachClients);
router.get("/settings", getWhatsAppSettings);
router.put("/settings", updateWhatsAppSettings);

router.get("/templates", getWhatsAppTemplates);
router.post("/templates", createWhatsAppTemplate);
router.put("/templates/:id", updateWhatsAppTemplate);
router.delete("/templates/:id", deleteWhatsAppTemplate);

router.post("/send", sendWhatsAppMessage);
router.post("/log-manual", logManualWhatsAppOpen);
router.get("/logs", getWhatsAppLogs);

export default router;
