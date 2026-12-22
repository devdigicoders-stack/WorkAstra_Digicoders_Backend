import WhatsAppSettings from "../models/WhatsAppSettingsSchema.js";
import WhatsAppTemplate from "../models/WhatsAppTemplateSchema.js";
import WhatsAppLog from "../models/WhatsAppLogSchema.js";
import User from "../models/UserSchema.js";
import Role from "../models/roleSchema.js";
import { encryptField, decryptField } from "../utills/cryptoHelper.js";

/** Middleware: allow ONLY admin and super_admin roles */
export const requireAdminOrSuperAdmin = async (req, res, next) => {
    try {
        const user = await User.findById(req.user.userId)
            .select("role isActive companyId")
            .populate("role", "name")
            .lean();
        if (!user || user.isActive === false) {
            return res.status(403).json({ success: false, message: "Account inactive or not found" });
        }
        const roleName = (user.role?.name || req.user.role || "").toLowerCase();
        if (roleName !== "admin" && roleName !== "super_admin") {
            return res.status(403).json({ success: false, message: "Access denied. Only Admin and Super Admin allowed." });
        }
        req.resolvedRoleName = roleName;
        req.resolvedCompanyId = user.companyId || req.user.company || null;
        next();
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

const getScopeCompanyId = (req) => {
    if (req.resolvedRoleName === "super_admin") {
        return req.query.companyId || req.body?.companyId || null;
    }
    return req.resolvedCompanyId || null;
};

const maskSecret = (raw) => {
    if (!raw) return "";
    const s = String(raw);
    if (s.length <= 4) return "••••";
    return `••••••${s.slice(-4)}`;
};

const formatPhone = (raw = "", countryCode = "91") => {
    const digits = String(raw).replace(/\D/g, "");
    if (!digits) return "";
    const cc = String(countryCode || "91").replace(/\D/g, "") || "91";
    if (digits.length === 10) return `${cc}${digits}`;
    return digits;
};

const resolveClientPlaceholders = (text = "", client = {}) => {
    const fullName = `${client.firstName || ""} ${client.lastName || ""}`.trim() || "Client";
    return String(text)
        .replace(/\{\{\s*client_name\s*\}\}/gi, fullName)
        .replace(/\{\{\s*first_name\s*\}\}/gi, client.firstName || fullName)
        .replace(/\{\{\s*client_phone\s*\}\}/gi, client.phone || "")
        .replace(/\{\{\s*client_email\s*\}\}/gi, client.email || "");
};

const renderTemplateBody = (bodyText = "", vars = [], client = {}) => {
    let rendered = resolveClientPlaceholders(bodyText, client);
    vars.forEach((val, idx) => {
        const resolvedVal = resolveClientPlaceholders(val ?? "", client);
        rendered = rendered.replace(new RegExp(`\\{\\{\\s*${idx + 1}\\s*\\}\\}`, "g"), resolvedVal);
    });
    return rendered;
};

const findActiveSettings = async (companyId) => {
    if (companyId) {
        return WhatsAppSettings.findOne({ companyId }).lean();
    }
    return WhatsAppSettings.findOne({ companyId: null }).lean();
};

const dispatchMetaCloud = async ({ settings, toPhone, template, resolvedVars, customMessage }) => {
    const version = (settings.apiVersion || "v20.0").trim();
    const phoneNumberId = (settings.phoneNumberId || "").trim();
    const accessToken = decryptField(settings.accessToken);
    if (!phoneNumberId || !accessToken) {
        throw new Error("Meta Phone Number ID or Access Token is missing");
    }

    const endpoint = `https://graph.facebook.com/${version}/${phoneNumberId}/messages`;
    const payload = template
        ? {
            messaging_product: "whatsapp",
            to: toPhone,
            type: "template",
            template: {
                name: template.name,
                language: { code: template.languageCode || "en" },
                ...(resolvedVars.length > 0
                    ? {
                        components: [{
                            type: "body",
                            parameters: resolvedVars.map((v) => ({ type: "text", text: String(v || "-") })),
                        }],
                    }
                    : {}),
            },
        }
        : {
            messaging_product: "whatsapp",
            to: toPhone,
            type: "text",
            text: { preview_url: false, body: customMessage },
        };

    const resp = await fetch(endpoint, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
        throw new Error(data?.error?.message || `Meta API HTTP ${resp.status}`);
    }
    return data?.messages?.[0]?.id || "";
};

const dispatchWebhook = async ({ settings, toPhone, client, template, resolvedVars, renderedMessage }) => {
    const url = (settings.webhookUrl || "").trim();
    if (!url) throw new Error("Webhook API URL is missing");
    const apiKey = decryptField(settings.webhookApiKey);

    const headers = { "Content-Type": "application/json" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const resp = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
            to: toPhone,
            recipientName: `${client.firstName || ""} ${client.lastName || ""}`.trim(),
            templateName: template?.name || null,
            languageCode: template?.languageCode || "en",
            variables: resolvedVars,
            message: renderedMessage,
        }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
        throw new Error(data?.message || data?.error || `Webhook HTTP ${resp.status}`);
    }
    return data?.messageId || data?.id || "";
};

// GET /api/whatsapp/clients
export const getOutreachClients = async (req, res) => {
    try {
        const companyId = getScopeCompanyId(req);
        if (req.resolvedRoleName !== "super_admin" && !companyId) {
            return res.json({ success: true, clients: [] });
        }

        const clientRoles = await Role.find({ name: { $regex: /^client$/i } }).select("_id").lean();
        const roleIds = clientRoles.map((r) => r._id);

        const filter = { role: { $in: roleIds }, isActive: true };
        if (req.resolvedRoleName !== "super_admin") {
            filter.companyId = companyId;
        } else if (companyId) {
            filter.companyId = companyId;
        }

        const clients = await User.find(filter)
            .select("firstName lastName email phone profilePic companyId companyName address createdAt")
            .populate("companyId", "name")
            .sort({ createdAt: -1 })
            .lean();

        const clientIds = clients.map((c) => c._id);
        const logFilter = { clientId: { $in: clientIds } };
        if (req.resolvedRoleName !== "super_admin") logFilter.companyId = companyId;
        const recentLogs = await WhatsAppLog.find(logFilter)
            .sort({ sentAt: -1 })
            .select("clientId status templateName sentAt sendMode")
            .lean();

        const logStatsMap = new Map();
        for (const l of recentLogs) {
            const cid = String(l.clientId);
            if (!logStatsMap.has(cid)) {
                logStatsMap.set(cid, {
                    totalSent: 0,
                    lastSentAt: l.sentAt,
                    lastStatus: l.status,
                    lastTemplate: l.templateName || "Direct Message",
                });
            }
            if (l.status === "sent") {
                logStatsMap.get(cid).totalSent += 1;
            }
        }

        const enriched = clients.map((c) => ({
            ...c,
            whatsappStats: logStatsMap.get(String(c._id)) || null,
        }));

        res.json({ success: true, clients: enriched });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

// GET /api/whatsapp/settings
export const getWhatsAppSettings = async (req, res) => {
    try {
        const companyId = getScopeCompanyId(req);
        const settings = await findActiveSettings(companyId);
        const rawToken = settings?.accessToken ? decryptField(settings.accessToken) : "";
        const rawKey = settings?.webhookApiKey ? decryptField(settings.webhookApiKey) : "";

        res.json({
            success: true,
            settings: {
                provider: settings?.provider || "meta_cloud",
                isEnabled: Boolean(settings?.isEnabled),
                apiVersion: settings?.apiVersion || "v20.0",
                phoneNumberId: settings?.phoneNumberId || "",
                wabaId: settings?.wabaId || "",
                defaultCountryCode: settings?.defaultCountryCode || "91",
                webhookUrl: settings?.webhookUrl || "",
                hasAccessToken: Boolean(rawToken),
                accessTokenMasked: maskSecret(rawToken),
                hasWebhookKey: Boolean(rawKey),
                webhookApiKeyMasked: maskSecret(rawKey),
                apiConfigured: Boolean(
                    settings?.isEnabled &&
                    (settings.provider === "webhook"
                        ? settings.webhookUrl
                        : settings.phoneNumberId && rawToken)
                ),
            },
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

// PUT /api/whatsapp/settings
export const updateWhatsAppSettings = async (req, res) => {
    try {
        const companyId = getScopeCompanyId(req);
        const {
            provider = "meta_cloud",
            isEnabled = false,
            apiVersion = "v20.0",
            phoneNumberId = "",
            wabaId = "",
            accessToken,
            defaultCountryCode = "91",
            webhookUrl = "",
            webhookApiKey,
        } = req.body;

        let doc = await WhatsAppSettings.findOne({ companyId });
        if (!doc) {
            doc = new WhatsAppSettings({ companyId });
        }

        doc.provider = provider === "webhook" ? "webhook" : "meta_cloud";
        doc.isEnabled = Boolean(isEnabled);
        doc.apiVersion = (apiVersion || "v20.0").trim();
        doc.phoneNumberId = (phoneNumberId || "").trim();
        doc.wabaId = (wabaId || "").trim();
        doc.defaultCountryCode = (defaultCountryCode || "91").replace(/\D/g, "") || "91";
        doc.webhookUrl = (webhookUrl || "").trim();
        doc.updatedBy = req.user.userId;

        if (accessToken && !String(accessToken).startsWith("••••")) {
            doc.accessToken = encryptField(String(accessToken).trim());
        }
        if (webhookApiKey && !String(webhookApiKey).startsWith("••••")) {
            doc.webhookApiKey = encryptField(String(webhookApiKey).trim());
        }

        await doc.save();

        const rawToken = doc.accessToken ? decryptField(doc.accessToken) : "";
        const rawKey = doc.webhookApiKey ? decryptField(doc.webhookApiKey) : "";

        res.json({
            success: true,
            message: "WhatsApp API settings saved successfully",
            settings: {
                provider: doc.provider,
                isEnabled: doc.isEnabled,
                apiVersion: doc.apiVersion,
                phoneNumberId: doc.phoneNumberId,
                wabaId: doc.wabaId,
                defaultCountryCode: doc.defaultCountryCode,
                webhookUrl: doc.webhookUrl,
                hasAccessToken: Boolean(rawToken),
                accessTokenMasked: maskSecret(rawToken),
                hasWebhookKey: Boolean(rawKey),
                webhookApiKeyMasked: maskSecret(rawKey),
                apiConfigured: Boolean(
                    doc.isEnabled &&
                    (doc.provider === "webhook" ? doc.webhookUrl : doc.phoneNumberId && rawToken)
                ),
            },
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

// GET /api/whatsapp/templates
export const getWhatsAppTemplates = async (req, res) => {
    try {
        const companyId = getScopeCompanyId(req);
        if (req.resolvedRoleName !== "super_admin" && !companyId) {
            return res.json({ success: true, templates: [] });
        }

        const filter = { isActive: true };
        if (req.resolvedRoleName !== "super_admin") {
            filter.companyId = companyId;
        } else if (companyId) {
            filter.companyId = companyId;
        }

        const templates = await WhatsAppTemplate.find(filter)
            .populate("companyId", "name")
            .sort({ createdAt: -1 })
            .lean();
        res.json({ success: true, templates });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

// POST /api/whatsapp/templates
export const createWhatsAppTemplate = async (req, res) => {
    try {
        const companyId = getScopeCompanyId(req);
        if (req.resolvedRoleName !== "super_admin" && !companyId) {
            return res.status(400).json({ success: false, message: "Company is required to create a template" });
        }
        const {
            name,
            displayName,
            languageCode = "en",
            category = "UTILITY",
            approvalStatus = "approved",
            bodyText,
            variableLabels = [],
        } = req.body;

        if (!name?.trim() || !displayName?.trim() || !bodyText?.trim()) {
            return res.status(400).json({
                success: false,
                message: "Template Meta Name, Display Title, and Body Text are required",
            });
        }

        const slug = name.trim().toLowerCase().replace(/\s+/g, "_");
        const template = await WhatsAppTemplate.create({
            companyId,
            name: slug,
            displayName: displayName.trim(),
            languageCode: (languageCode || "en").trim(),
            category,
            approvalStatus,
            bodyText: bodyText.trim(),
            variableLabels: Array.isArray(variableLabels) ? variableLabels : [],
            createdBy: req.user.userId,
            updatedBy: req.user.userId,
        });

        res.status(201).json({ success: true, template, message: "WhatsApp template saved" });
    } catch (err) {
        if (err.code === 11000) {
            return res.status(409).json({
                success: false,
                message: "A template with this exact Meta name and language already exists",
            });
        }
        res.status(500).json({ success: false, message: err.message });
    }
};

// PUT /api/whatsapp/templates/:id
export const updateWhatsAppTemplate = async (req, res) => {
    try {
        const companyId = getScopeCompanyId(req);
        const { name, displayName, languageCode, category, approvalStatus, bodyText, variableLabels } = req.body;
        const update = { updatedBy: req.user.userId };
        if (name !== undefined) update.name = name.trim().toLowerCase().replace(/\s+/g, "_");
        if (displayName !== undefined) update.displayName = displayName.trim();
        if (languageCode !== undefined) update.languageCode = languageCode.trim();
        if (category !== undefined) update.category = category;
        if (approvalStatus !== undefined) update.approvalStatus = approvalStatus;
        if (bodyText !== undefined) update.bodyText = bodyText.trim();
        if (variableLabels !== undefined) update.variableLabels = variableLabels;

        const filter = { _id: req.params.id, isActive: true };
        if (req.resolvedRoleName !== "super_admin") {
            filter.companyId = companyId;
        }
        const template = await WhatsAppTemplate.findOneAndUpdate(filter, update, { new: true });
        if (!template) return res.status(404).json({ success: false, message: "Template not found for your company" });
        res.json({ success: true, template, message: "Template updated" });
    } catch (err) {
        if (err.code === 11000) {
            return res.status(409).json({ success: false, message: "Template name and language must be unique" });
        }
        res.status(500).json({ success: false, message: err.message });
    }
};

// DELETE /api/whatsapp/templates/:id
export const deleteWhatsAppTemplate = async (req, res) => {
    try {
        const companyId = getScopeCompanyId(req);
        const filter = { _id: req.params.id, isActive: true };
        if (req.resolvedRoleName !== "super_admin") {
            filter.companyId = companyId;
        }
        const tpl = await WhatsAppTemplate.findOneAndUpdate(filter, { isActive: false, updatedBy: req.user.userId }, { new: true });
        if (!tpl) return res.status(404).json({ success: false, message: "Template not found for your company" });
        res.json({ success: true, message: "Template deleted" });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

// POST /api/whatsapp/send
export const sendWhatsAppMessage = async (req, res) => {
    try {
        const { clientIds = [], templateId, variables = [], customMessage = "" } = req.body;
        if (!Array.isArray(clientIds) || clientIds.length === 0) {
            return res.status(400).json({ success: false, message: "Select at least one client" });
        }

        const companyId = getScopeCompanyId(req);
        if (req.resolvedRoleName !== "super_admin" && !companyId) {
            return res.status(403).json({ success: false, message: "Company context missing" });
        }

        let template = null;
        if (templateId) {
            const tplFilter = { _id: templateId, isActive: true };
            if (req.resolvedRoleName !== "super_admin") {
                tplFilter.companyId = companyId;
            }
            template = await WhatsAppTemplate.findOne(tplFilter).lean();
            if (!template) return res.status(404).json({ success: false, message: "Selected template not found for this company" });
        }
        if (!template && !customMessage?.trim()) {
            return res.status(400).json({ success: false, message: "Select a template or enter a message" });
        }

        const clientFilter = { _id: { $in: clientIds } };
        if (req.resolvedRoleName !== "super_admin") {
            clientFilter.companyId = companyId;
        }
        const clients = await User.find(clientFilter)
            .select("firstName lastName email phone companyId")
            .lean();
        if (clients.length === 0) {
            return res.status(404).json({ success: false, message: "No matching clients found for your company" });
        }

        const isSettingsReady = (s) => {
            if (!s?.isEnabled) return false;
            const tok = s.accessToken ? decryptField(s.accessToken) : "";
            return s.provider === "webhook" ? Boolean(s.webhookUrl) : Boolean(s.phoneNumberId && tok);
        };

        const resolveClientSettings = async (clientCompId) => {
            const targetComp = companyId || clientCompId || null;
            if (targetComp) {
                const exact = await WhatsAppSettings.findOne({ companyId: targetComp }).lean();
                if (exact) return exact;
            }
            if (req.resolvedRoleName === "super_admin" && !companyId) {
                return WhatsAppSettings.findOne({ companyId: null }).lean();
            }
            return null;
        };

        const firstSettings = await resolveClientSettings(clients[0]?.companyId);
        const ccDefault = firstSettings?.defaultCountryCode || "91";
        const anyApiReady = isSettingsReady(firstSettings);

        // Check if WhatsApp API is configured for the scoped company
        if (!anyApiReady) {
            const fallbackRecipients = clients
                .map((c) => {
                    const phone = formatPhone(c.phone, ccDefault);
                    const resolvedVars = (variables || []).map((v) => resolveClientPlaceholders(v, c));
                    const msg = template
                        ? renderTemplateBody(template.bodyText, resolvedVars, c)
                        : resolveClientPlaceholders(customMessage, c);
                    return {
                        clientId: c._id,
                        name: `${c.firstName || ""} ${c.lastName || ""}`.trim(),
                        phone,
                        message: msg,
                        waUrl: phone ? `https://wa.me/${phone}?text=${encodeURIComponent(msg)}` : "",
                    };
                })
                .filter((r) => r.phone);

            return res.status(200).json({
                success: true,
                apiConfigured: false,
                message: "WhatsApp API is not configured yet for this company. Use WhatsApp Web fallback or configure API keys in Settings.",
                fallbackRecipients,
            });
        }

        const results = [];
        let sentCount = 0;
        let failedCount = 0;

        for (const client of clients) {
            const clientSettings = await resolveClientSettings(client.companyId);
            const effectiveCc = clientSettings?.defaultCountryCode || ccDefault;
            const phone = formatPhone(client.phone, effectiveCc);
            const fullName = `${client.firstName || ""} ${client.lastName || ""}`.trim() || "Client";
            const resolvedVars = (variables || []).map((v) => resolveClientPlaceholders(v, client));
            const renderedMessage = template
                ? renderTemplateBody(template.bodyText, resolvedVars, client)
                : resolveClientPlaceholders(customMessage, client);

            if (!isSettingsReady(clientSettings)) {
                failedCount += 1;
                const log = await WhatsAppLog.create({
                    companyId: client.companyId || companyId,
                    clientId: client._id,
                    recipientName: fullName,
                    recipientPhone: phone || "-",
                    templateId: template?._id || null,
                    templateName: template?.name || "Custom Message",
                    renderedMessage,
                    variables: resolvedVars,
                    sendMode: "meta_cloud",
                    status: "failed",
                    errorMessage: "WhatsApp API not configured for this client's company",
                    sentBy: req.user.userId,
                });
                results.push(log);
                continue;
            }

            if (!phone) {
                failedCount += 1;
                const log = await WhatsAppLog.create({
                    companyId: client.companyId || companyId,
                    clientId: client._id,
                    recipientName: fullName,
                    recipientPhone: "-",
                    templateId: template?._id || null,
                    templateName: template?.name || "Custom Message",
                    renderedMessage,
                    variables: resolvedVars,
                    sendMode: clientSettings.provider,
                    status: "failed",
                    errorMessage: "Client phone number missing",
                    sentBy: req.user.userId,
                });
                results.push(log);
                continue;
            }

            try {
                const externalMessageId = clientSettings.provider === "webhook"
                    ? await dispatchWebhook({ settings: clientSettings, toPhone: phone, client, template, resolvedVars, renderedMessage })
                    : await dispatchMetaCloud({ settings: clientSettings, toPhone: phone, template, resolvedVars, customMessage: renderedMessage });

                sentCount += 1;
                const log = await WhatsAppLog.create({
                    companyId: client.companyId || companyId,
                    clientId: client._id,
                    recipientName: fullName,
                    recipientPhone: phone,
                    templateId: template?._id || null,
                    templateName: template?.name || "Custom Message",
                    renderedMessage,
                    variables: resolvedVars,
                    sendMode: clientSettings.provider,
                    status: "sent",
                    externalMessageId,
                    sentBy: req.user.userId,
                });
                results.push(log);
            } catch (sendErr) {
                failedCount += 1;
                const log = await WhatsAppLog.create({
                    companyId: client.companyId || companyId,
                    clientId: client._id,
                    recipientName: fullName,
                    recipientPhone: phone,
                    templateId: template?._id || null,
                    templateName: template?.name || "Custom Message",
                    renderedMessage,
                    variables: resolvedVars,
                    sendMode: clientSettings.provider,
                    status: "failed",
                    errorMessage: sendErr?.message || "Failed to send",
                    sentBy: req.user.userId,
                });
                results.push(log);
            }
        }

        res.json({
            success: true,
            apiConfigured: true,
            sentCount,
            failedCount,
            message: `Sent ${sentCount} WhatsApp message(s)${failedCount ? `, ${failedCount} failed` : ""}`,
            results,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

// POST /api/whatsapp/log-manual
export const logManualWhatsAppOpen = async (req, res) => {
    try {
        const companyId = getScopeCompanyId(req);
        const { clientId, recipientName, recipientPhone, templateId, templateName, renderedMessage } = req.body;
        const log = await WhatsAppLog.create({
            companyId,
            clientId: clientId || null,
            recipientName: recipientName || "",
            recipientPhone: recipientPhone || "-",
            templateId: templateId || null,
            templateName: templateName || "WhatsApp Web Link",
            renderedMessage: renderedMessage || "",
            sendMode: "manual_wa_link",
            status: "opened_wa_link",
            sentBy: req.user.userId,
        });
        res.status(201).json({ success: true, log });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

// GET /api/whatsapp/logs
export const getWhatsAppLogs = async (req, res) => {
    try {
        const companyId = getScopeCompanyId(req);
        if (req.resolvedRoleName !== "super_admin" && !companyId) {
            return res.json({ success: true, logs: [] });
        }

        const { clientId, status } = req.query;
        const filter = {};
        if (req.resolvedRoleName !== "super_admin") {
            filter.companyId = companyId;
        } else if (companyId) {
            filter.companyId = companyId;
        }
        if (clientId) filter.clientId = clientId;
        if (status && status !== "all") filter.status = status;

        const logs = await WhatsAppLog.find(filter)
            .populate("sentBy", "firstName lastName")
            .populate("clientId", "firstName lastName email phone")
            .populate("companyId", "name")
            .sort({ sentAt: -1 })
            .limit(150)
            .lean();

        res.json({ success: true, logs });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
