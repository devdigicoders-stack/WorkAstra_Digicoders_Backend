import Project from "../models/ProjectSchema.js";
import Task from "../models/TaskSchema.js";
import { createNotification } from "../utills/notificationHelper.js";
import cloudinary from "../utills/cloudinary.js";
import { uploadToCloudinary, uploadManyToCloudinary } from "../middleware/multer.js";
import { getSubordinateIds } from "../utills/hierarchyHelper.js";
import { encryptField, decryptField, encryptProjectRecord, decryptProjectRecord } from "../utills/cryptoHelper.js";

const isProjectAdmin = (project, userId, userRole, userPermissions) =>
    userRole === "super_admin" ||
    (userPermissions || []).some(p => ["CREATE_PROJECT", "UPDATE_PROJECT"].includes(p)) ||
    project.createdBy._id?.toString() === userId ||
    project.createdBy.toString() === userId;

const canViewProjectPrice = (req) => {
    const roleName = (req.user?.role || "").toLowerCase();
    if (roleName === "super_admin" || roleName === "admin" || roleName === "client") return true;
    const perms = req.user?.permissions || [];
    return perms.some(p => ["MANAGE_PAYMENTS", "CREATE_PROJECT", "VIEW_ALL_PROJECTS"].includes(p));
};

const canManageProjectPriceChanges = (req) => {
    const roleName = (req.user?.role || "").toLowerCase();
    if (roleName === "super_admin" || roleName === "admin") return true;
    const perms = req.user?.permissions || [];
    return perms.some(p => ["CREATE_PROJECT", "UPDATE_PROJECT", "MANAGE_PAYMENTS"].includes(p));
};

const populateBundles = (query) => query.populate([
    { path: "fileBundles.uploadedBy", select: "firstName lastName" },
    { path: "fileBundles.sharedWith.user", select: "firstName lastName profilePic" },
    { path: "fileBundles.editLog.by", select: "firstName lastName" },
]);

const canAccessBundle = (bundle, userId, admin) => {
    if (admin) return true;
    if (bundle.isPublic) return true;
    if ((bundle.uploadedBy._id || bundle.uploadedBy).toString() === userId) return true;
    return bundle.sharedWith.some(s => (s.user?._id || s.user).toString() === userId);
};

const canEditBundle = (bundle, userId, admin) => {
    if (admin) return true;
    if ((bundle.uploadedBy._id || bundle.uploadedBy).toString() === userId) return true;
    if (bundle.isPublic && bundle.publicPermission === "read_write") return true;
    const entry = bundle.sharedWith.find(s => (s.user?._id || s.user).toString() === userId);
    return entry?.permission === "read_write";
};

const parseIdArray = (val) => {
    if (Array.isArray(val)) return val.filter(Boolean);
    if (typeof val === "string") {
        const trimmed = val.trim();
        if (!trimmed) return [];
        try {
            const parsed = JSON.parse(trimmed);
            return Array.isArray(parsed) ? parsed.filter(Boolean) : [];
        } catch {
            return trimmed.split(",").map(s => s.trim()).filter(Boolean);
        }
    }
    return [];
};

// ── CRUD ──────────────────────────────────────────────────────────────────────

export const createProject = async (req, res) => {
    try {
        const { name, description, status, startDate, endDate, price, members, companyId, clientIds } = req.body;
        if (!name?.trim()) {
            return res.status(400).json({ success: false, message: "Project name is required" });
        }
        const numericPrice = Number(price);
        if (!price || isNaN(numericPrice) || numericPrice <= 0) {
            return res.status(400).json({ success: false, message: "Project price is required and must be greater than 0" });
        }
        if (!req.file) {
            return res.status(400).json({ success: false, message: "Final proposal PDF is required" });
        }

        const uploadedProposal = await uploadToCloudinary(req.file, "digicoders/hrmsv2/project_proposals");
        const memberList = parseIdArray(members);
        const clientList = parseIdArray(clientIds);

        // Default to the main company if super_admin doesn't provide one
        const projectCompanyId = req.user.role === "super_admin" 
            ? (companyId || req.user.company || "6a4c92d17d320da930b38f01") 
            : req.user.company;
        const project = await Project.create({
            name: name.trim(),
            description,
            status: status || "active",
            startDate: startDate || null,
            endDate: endDate || null,
            basePrice: encryptField(numericPrice),
            price: encryptField(numericPrice),
            receivedAmount: encryptField(0),
            members: memberList,
            companyId: projectCompanyId,
            clientIds: clientList,
            finalProposal: {
                url: uploadedProposal.url,
                publicId: uploadedProposal.publicId,
                name: req.file.originalname,
            },
            createdBy: req.user.userId,
        });

        if (memberList.length > 0) {
            await createNotification({
                userId: memberList,
                title: "New Project Assigned",
                message: `You have been added to the project "${name.trim()}"`,
                type: "system",
                createdBy: req.user.userId
            });
        }

        res.status(201).json({ success: true, data: decryptProjectRecord(project) });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

export const getProjects = async (req, res) => {
    try {
        const isSuperAdmin = req.user.role === "super_admin";
        const hasAdminPerm = (req.user.permissions || []).some(p =>
            ["VIEW_ALL_PROJECTS", "CREATE_PROJECT"].includes(p)
        );
        const filter = { isDeleted: false };

        if (isSuperAdmin) {
            // Super Admin sees all projects across all companies
        } else {
            // Hierarchy filter:
            // Get all subordinate user IDs (self + children + grandchildren)
            // Admin B1 sees projects where B1's team members are involved
            // Admin B2 does NOT see Admin B1's team projects
            const allowedIds = await getSubordinateIds(req.user.userId);

            if (hasAdminPerm) {
                // Admin with permission: see all projects in their hierarchy's company scope
                // but restrict to subordinate members
                filter.$or = [
                    { members: { $in: allowedIds } },
                    { createdBy: { $in: allowedIds } }
                ];
            } else {
                // Regular employee/manager: only their own projects
                filter.$or = [
                    { members: req.user.userId },
                    { createdBy: req.user.userId },
                    { clientIds: req.user.userId }
                ];
            }
        }

        const projects = await Project.find(filter)
            .populate("createdBy", "firstName lastName profilePic")
            .populate("members", "firstName lastName profilePic")
            .populate("clientIds", "firstName lastName profilePic email")
            .populate("priceChanges.createdBy", "firstName lastName")
            .sort({ createdAt: -1 });

        // Aggregate task stats for these projects
        const projectIds = projects.map(p => p._id);
        const tasks = await Task.find({ project: { $in: projectIds }, isDeleted: false }).select("project status");

        const taskMap = {};
        for (const t of tasks) {
            const pid = t.project?.toString();
            if (!pid) continue;
            if (!taskMap[pid]) taskMap[pid] = { total: 0, done: 0, pending: 0 };
            taskMap[pid].total += 1;
            if (t.status === "done") {
                taskMap[pid].done += 1;
            } else {
                taskMap[pid].pending += 1;
            }
        }

        const showPrice = canViewProjectPrice(req);
        const enrichedProjects = projects.map(p => {
            const pObj = decryptProjectRecord(p);
            if (!showPrice) {
                delete pObj.basePrice;
                delete pObj.price;
                delete pObj.receivedAmount;
                delete pObj.priceChanges;
            }
            const stats = taskMap[p._id.toString()] || { total: 0, done: 0, pending: 0 };
            pObj.tasksCount = stats.total;
            pObj.completedTasksCount = stats.done;
            pObj.pendingTasksCount = stats.pending;
            pObj.progress = stats.total > 0 ? Math.round((stats.done / stats.total) * 100) : 0;
            return pObj;
        });

        res.json({ success: true, data: enrichedProjects });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

export const getProjectById = async (req, res) => {
    try {
        const project = await Project.findOne({ _id: req.params.id, isDeleted: false })
            .populate("createdBy", "firstName lastName profilePic")
            .populate("members", "firstName lastName profilePic email")
            .populate("clientIds", "firstName lastName profilePic email")
            .populate("priceChanges.createdBy", "firstName lastName");
        if (!project) return res.status(404).json({ success: false, message: "Project not found" });

        const userId = req.user.userId;
        const isAdmin = req.user.role === "super_admin" || (req.user.permissions || []).some(p =>
            ["VIEW_ALL_PROJECTS", "CREATE_PROJECT"].includes(p)
        );
        const isMember = project.members.some(m => m._id.toString() === userId);
        const isCreator = project.createdBy._id.toString() === userId;
        const isClient = project.clientIds?.some(c => c._id.toString() === userId);
        if (!isAdmin && !isMember && !isCreator && !isClient)
            return res.status(403).json({ success: false, message: "Access denied" });

        const pObj = decryptProjectRecord(project);
        if (!canViewProjectPrice(req)) {
            delete pObj.basePrice;
            delete pObj.price;
            delete pObj.receivedAmount;
            delete pObj.priceChanges;
        }
        res.json({ success: true, data: pObj });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

export const updateProject = async (req, res) => {
    try {
        const updateData = { ...req.body, updatedBy: req.user.userId };
        delete updateData.finalProposal;

        if (req.body.members !== undefined) {
            updateData.members = parseIdArray(req.body.members);
        }
        if (req.body.clientIds !== undefined) {
            updateData.clientIds = parseIdArray(req.body.clientIds);
        }

        if (!canViewProjectPrice(req)) {
            delete updateData.price;
            delete updateData.receivedAmount;
        } else {
            if (updateData.price !== undefined) {
                const numericPrice = Number(updateData.price);
                if (isNaN(numericPrice) || numericPrice <= 0) {
                    return res.status(400).json({ success: false, message: "Project price must be greater than 0" });
                }
                updateData.price = encryptField(numericPrice);
            }
            if (updateData.receivedAmount !== undefined) {
                updateData.receivedAmount = encryptField(Number(updateData.receivedAmount) || 0);
            }
        }

        if (req.file) {
            const uploadedProposal = await uploadToCloudinary(req.file, "digicoders/hrmsv2/project_proposals");
            updateData.finalProposal = {
                url: uploadedProposal.url,
                publicId: uploadedProposal.publicId,
                name: req.file.originalname,
            };
        }

        const existing = await Project.findById(req.params.id);
        if (updateData.price !== undefined && existing && (!existing.priceChanges || existing.priceChanges.length === 0)) {
            updateData.basePrice = updateData.price;
        }
        const project = await Project.findByIdAndUpdate(
            req.params.id, updateData, { returnDocument: 'after' }
        );
        
        const oldMembers = existing ? existing.members.map(m => m.toString()) : [];
        const currentMembers = project.members || [];
        const newMembers = currentMembers.filter(m => !oldMembers.includes(m.toString()));
        
        if (newMembers.length > 0) {
            await createNotification({
                userId: newMembers,
                title: "Project Assigned",
                message: `You have been added to the project "${project.name}"`,
                type: "system",
                createdBy: req.user.userId
            });
        }

        // Auto-update lead if status is completed
        if (req.body.status === "completed" && existing.status !== "completed" && project.leadId) {
            const { default: Lead } = await import("../models/LeadSchema.js");
            await Lead.findByIdAndUpdate(project.leadId, { 
                $set: { status: "Project Done" },
                $push: { 
                    history: { 
                        changedBy: req.user.userId, 
                        changedAt: new Date(), 
                        changes: { status: { from: existing?.status || "Sent to Project Team", to: "Project Done" } } 
                    } 
                }
            });
        }

        const pObj = decryptProjectRecord(project);
        if (!canViewProjectPrice(req)) {
            delete pObj.basePrice;
            delete pObj.price;
            delete pObj.receivedAmount;
            delete pObj.priceChanges;
        }
        res.json({ success: true, data: pObj });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

export const addProjectPriceChange = async (req, res) => {
    try {
        if (!canManageProjectPriceChanges(req)) {
            return res.status(403).json({ success: false, message: "Only Admin or Project Manager can revise project cost" });
        }

        const { type = "addition", title, amount, note = "", date, reopenProject } = req.body;
        if (!title?.trim()) {
            return res.status(400).json({ success: false, message: "Module / change title is required" });
        }
        const amt = parseFloat(Number(amount).toFixed(2));
        if (!amt || Number.isNaN(amt) || amt <= 0) {
            return res.status(400).json({ success: false, message: "Valid amount greater than 0 is required" });
        }
        const changeType = type === "deduction" ? "deduction" : "addition";

        const project = await Project.findOne({ _id: req.params.id, isDeleted: false });
        if (!project) {
            return res.status(404).json({ success: false, message: "Project not found" });
        }

        const currentPrice = Number(decryptField(project.price)) || 0;
        if (project.basePrice === null || project.basePrice === undefined || project.basePrice === "") {
            project.basePrice = encryptField(currentPrice);
        }

        const delta = changeType === "deduction" ? -amt : amt;
        const newPrice = parseFloat((currentPrice + delta).toFixed(2));
        if (newPrice < 0) {
            return res.status(400).json({ success: false, message: "Deduction cannot reduce project price below ₹0" });
        }

        let proposalPdf = { url: null, publicId: null, name: null };
        if (req.file) {
            const uploaded = await uploadToCloudinary(req.file, "digicoders/hrmsv2/project_proposals");
            proposalPdf = {
                url: uploaded.url,
                publicId: uploaded.publicId,
                name: req.file.originalname,
            };
        }

        const istDate = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().split("T")[0];
        project.priceChanges.push({
            type: changeType,
            title: title.trim(),
            amount: amt,
            note: (note || "").trim(),
            proposalPdf,
            date: date || istDate,
            previousPrice: currentPrice,
            newPrice,
            createdBy: req.user.userId,
        });
        project.price = encryptField(newPrice);

        const shouldReopen = reopenProject === true || reopenProject === "true";
        if (shouldReopen && changeType === "addition" && project.status === "completed") {
            project.status = "active";
        }

        await project.save();

        // Notify clients & project members about scope/cost update
        try {
            const notifyUsers = [
                ...(project.clientIds || []),
                ...(project.members || []),
            ]
                .map(u => u.toString())
                .filter((v, i, a) => v !== String(req.user.userId) && a.indexOf(v) === i);

            if (notifyUsers.length > 0) {
                const sign = changeType === "deduction" ? "-" : "+";
                await createNotification({
                    userId: notifyUsers,
                    title: `Project Scope Updated: ${project.name}`,
                    message: `${title.trim()} (${sign}₹${amt.toLocaleString("en-IN")}). Updated Deal Value: ₹${newPrice.toLocaleString("en-IN")}.`,
                    type: "system",
                    createdBy: req.user.userId,
                });
            }
        } catch (notifErr) {
            console.error("Notification error in addProjectPriceChange:", notifErr);
        }

        const updated = await Project.findById(project._id)
            .populate("createdBy", "firstName lastName profilePic")
            .populate("members", "firstName lastName profilePic email")
            .populate("clientIds", "firstName lastName profilePic email")
            .populate("priceChanges.createdBy", "firstName lastName");

        res.status(201).json({
            success: true,
            message: changeType === "addition" ? "Module & price increase recorded" : "Deduction / discount recorded",
            data: decryptProjectRecord(updated),
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

export const deleteProjectPriceChange = async (req, res) => {
    try {
        if (!canManageProjectPriceChanges(req)) {
            return res.status(403).json({ success: false, message: "Permission denied" });
        }

        const project = await Project.findOne({ _id: req.params.id, isDeleted: false });
        if (!project) return res.status(404).json({ success: false, message: "Project not found" });

        const entry = project.priceChanges.id(req.params.changeId);
        if (!entry) return res.status(404).json({ success: false, message: "Price change entry not found" });

        const currentPrice = Number(decryptField(project.price)) || 0;
        const revertDelta = entry.type === "deduction" ? Number(entry.amount) : -Number(entry.amount);
        const revertedPrice = Math.max(0, parseFloat((currentPrice + revertDelta).toFixed(2)));

        entry.deleteOne();
        project.price = encryptField(revertedPrice);
        await project.save();

        const updated = await Project.findById(project._id)
            .populate("createdBy", "firstName lastName profilePic")
            .populate("members", "firstName lastName profilePic email")
            .populate("clientIds", "firstName lastName profilePic email")
            .populate("priceChanges.createdBy", "firstName lastName");

        res.json({ success: true, message: "Price revision reverted", data: decryptProjectRecord(updated) });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

export const deleteProject = async (req, res) => {
    try {
        const canDelete = req.user.role === "super_admin" ||
            (req.user.permissions || []).includes("DELETE_PROJECT");
        if (!canDelete) return res.status(403).json({ success: false, message: "Permission denied" });

        await Project.findByIdAndUpdate(req.params.id, { isDeleted: true });
        await Task.updateMany({ project: req.params.id }, { isDeleted: true });
        res.json({ success: true, message: "Project deleted" });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

// ── File Bundles ──────────────────────────────────────────────────────────────

export const getFileBundles = async (req, res) => {
    try {
        const project = await populateBundles(
            Project.findOne({ _id: req.params.id, isDeleted: false })
        );
        if (!project) return res.status(404).json({ success: false, message: "Project not found" });

        const userId = req.user.userId;
        const admin = isProjectAdmin(project, userId, req.user.role, req.user.permissions);

        const bundles = project.fileBundles
            .filter(b => canAccessBundle(b, userId, admin))
            .map(b => ({ ...b.toObject(), canEdit: canEditBundle(b, userId, admin) }));
        res.json({ success: true, data: bundles, isAdmin: admin });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

export const createFileBundle = async (req, res) => {
    try {
        const { name, links, envContent, isPublic, publicPermission, sharedWith } = req.body;
        const project = await Project.findOne({ _id: req.params.id, isDeleted: false });
        if (!project) return res.status(404).json({ success: false, message: "Project not found" });

        const isSuperAdmin = req.user.role === "super_admin";
        const hasProjectManagePermission = (req.user.permissions || []).some(p => ["CREATE_PROJECT", "UPDATE_PROJECT"].includes(p));
        const isProjectCreator = project.createdBy?.toString() === req.user.userId || project.createdBy?._id?.toString() === req.user.userId;
        const hasUploadPermission = (req.user.permissions || []).includes("UPLOAD_PROJECT_FILE");

        if (!isSuperAdmin && !hasProjectManagePermission && !isProjectCreator && !hasUploadPermission) {
            return res.status(403).json({ success: false, message: "You do not have permission to upload files to this project." });
        }

        const pub = isPublic === "false" || isPublic === false ? false : true;
        const shared = sharedWith
            ? (Array.isArray(sharedWith) ? sharedWith : JSON.parse(sharedWith)).map(s =>
                typeof s === "object" ? s : { user: s, permission: "read_write" }
              )
            : [];

        let parsedLinks = [];
        try { parsedLinks = links ? JSON.parse(links) : []; } catch { parsedLinks = []; }

        const uploadedFiles = await uploadManyToCloudinary(req.files || []);
        const logEntries = [];
        uploadedFiles.forEach(f => logEntries.push({ action: `Added file: ${f.name}`, by: req.user.userId }));
        parsedLinks.filter(l => l.url?.trim()).forEach(l => logEntries.push({ action: `Added link: ${l.title || l.url}`, by: req.user.userId }));
        if (envContent?.trim()) logEntries.push({ action: "Added ENV variables", by: req.user.userId });

        if (!uploadedFiles.length && !parsedLinks.filter(l => l.url?.trim()).length && !envContent?.trim())
            return res.status(400).json({ success: false, message: "Nothing to add" });

        const bundle = {
            name,
            isPublic: pub,
            publicPermission: publicPermission || "read_write",
            sharedWith: shared,
            uploadedBy: req.user.userId,
            links: parsedLinks.filter(l => l.url?.trim()),
            envContent: envContent?.trim() || undefined,
            files: uploadedFiles.map(f => ({ name: f.name, url: f.url, publicId: f.publicId, resourceType: f.resourceType })),
            editLog: logEntries,
        };

        await Project.findByIdAndUpdate(req.params.id, { $push: { fileBundles: bundle } });

        const updated = await populateBundles(Project.findById(req.params.id));
        const userId = req.user.userId;
        const admin = isProjectAdmin(updated, userId, req.user.role, req.user.permissions);
        res.status(201).json({ success: true, data: updated.fileBundles.filter(b => canAccessBundle(b, userId, admin)) });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

export const updateFileBundle = async (req, res) => {
    try {
        const { id, bundleId } = req.params;
        const { addLinks, removeLinks, removeFiles, envContent, isPublic, publicPermission, sharedWith } = req.body;

        const project = await Project.findOne({ _id: id, isDeleted: false });
        if (!project) return res.status(404).json({ success: false, message: "Project not found" });

        const userId = req.user.userId;
        const admin = isProjectAdmin(project, userId, req.user.role, req.user.permissions);
        const bundle = project.fileBundles.id(bundleId);
        if (!bundle) return res.status(404).json({ success: false, message: "Bundle not found" });

        if (!canEditBundle(bundle, userId, admin))
            return res.status(403).json({ success: false, message: "You only have read access" });

        const logEntries = [];

        // Add new uploaded files
        const newFiles = await uploadManyToCloudinary(req.files || []);
        newFiles.forEach(f => {
            bundle.files.push({ name: f.name, url: f.url, publicId: f.publicId, resourceType: f.resourceType });
            logEntries.push({ action: `Added file: ${f.name}`, by: userId });
        });

        // Add new links
        let newLinks = [];
        try { newLinks = addLinks ? JSON.parse(addLinks) : []; } catch { newLinks = []; }
        newLinks.filter(l => l.url?.trim()).forEach(l => {
            bundle.links.push(l);
            logEntries.push({ action: `Added link: ${l.title || l.url}`, by: userId });
        });

        // Remove links by index
        let removeLinksArr = [];
        try { removeLinksArr = removeLinks ? JSON.parse(removeLinks) : []; } catch { removeLinksArr = []; }
        if (removeLinksArr.length) {
            const removed = removeLinksArr.map(i => bundle.links[i]?.title || bundle.links[i]?.url).filter(Boolean);
            bundle.links = bundle.links.filter((_, i) => !removeLinksArr.includes(i));
            removed.forEach(r => logEntries.push({ action: `Removed link: ${r}`, by: userId }));
        }

        // Remove files by id
        let removeFilesArr = [];
        try { removeFilesArr = removeFiles ? JSON.parse(removeFiles) : []; } catch { removeFilesArr = []; }
        for (const fid of removeFilesArr) {
            const f = bundle.files.id(fid);
            if (f) {
                logEntries.push({ action: `Removed file: ${f.name}`, by: userId });
                if (f.publicId) await cloudinary.uploader.destroy(f.publicId, { resource_type: f.resourceType || "raw" }).catch(() => {});
                f.deleteOne();
            }
        }

        // Update ENV
        if (envContent !== undefined) {
            const action = bundle.envContent ? "Updated ENV variables" : "Added ENV variables";
            bundle.envContent = envContent;
            logEntries.push({ action, by: userId });
        }

        // Update access (admin only)
        if (admin) {
            if (isPublic !== undefined) bundle.isPublic = isPublic === "false" || isPublic === false ? false : true;
            if (publicPermission !== undefined) bundle.publicPermission = publicPermission;
            if (sharedWith !== undefined) {
                const parsed = typeof sharedWith === "string" ? JSON.parse(sharedWith) : sharedWith;
                bundle.sharedWith = parsed.map(s => typeof s === "object" ? s : { user: s, permission: "read_write" });
            }
        }

        logEntries.forEach(e => bundle.editLog.push(e));
        await project.save();

        const updated = await populateBundles(Project.findById(id));
        const updAdmin = isProjectAdmin(updated, userId, req.user.role, req.user.permissions);
        res.json({ success: true, data: updated.fileBundles.filter(b => canAccessBundle(b, userId, updAdmin)) });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

export const deleteFileBundle = async (req, res) => {
    try {
        const { id, bundleId } = req.params;
        const project = await Project.findOne({ _id: id, isDeleted: false });
        if (!project) return res.status(404).json({ success: false, message: "Project not found" });

        const userId = req.user.userId;
        const admin = isProjectAdmin(project, userId, req.user.role, req.user.permissions);
        const bundle = project.fileBundles.id(bundleId);
        if (!bundle) return res.status(404).json({ success: false, message: "Bundle not found" });

        if (!admin && bundle.uploadedBy.toString() !== userId)
            return res.status(403).json({ success: false, message: "Not allowed" });

        for (const f of bundle.files) {
            if (f.publicId) await cloudinary.uploader.destroy(f.publicId, { resource_type: f.resourceType || "raw" }).catch(() => {});
        }

        bundle.deleteOne();
        await project.save();
        res.json({ success: true, message: "Deleted" });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

export const updateBundleAccess = async (req, res) => {
    try {
        const { id, bundleId } = req.params;
        const { sharedWith, isPublic, publicPermission } = req.body;
        const project = await Project.findOne({ _id: id, isDeleted: false });
        if (!project) return res.status(404).json({ success: false, message: "Project not found" });

        const userId = req.user.userId;
        const admin = isProjectAdmin(project, userId, req.user.role, req.user.permissions);
        if (!admin) return res.status(403).json({ success: false, message: "Only admin or project owner can manage access" });

        const bundle = project.fileBundles.id(bundleId);
        if (!bundle) return res.status(404).json({ success: false, message: "Bundle not found" });

        if (sharedWith !== undefined)
            bundle.sharedWith = sharedWith.map(s => typeof s === "object" ? s : { user: s, permission: "read_write" });
        if (isPublic !== undefined) bundle.isPublic = isPublic;
        if (publicPermission !== undefined) bundle.publicPermission = publicPermission;
        bundle.editLog.push({ action: "Access updated", by: userId });

        await project.save();
        const updated = await populateBundles(Project.findById(id));
        res.json({ success: true, data: updated.fileBundles });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
