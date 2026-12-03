import express from 'express';
import { query } from 'express-validator';
import { protect } from '../middleware/authMiddleware.js';
import { handleValidation } from '../middleware/validationMiddleware.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { requireAiAccess } from './aiAccess.js';
import Branch from '../models/Branch.js';
import LicenseType from '../models/LicenseType.js';
import Authority from '../models/Authority.js';
import Supplier from '../models/Supplier.js';
import User from '../models/User.js';
import Task from '../models/Task.js';
import RentAgreement from '../models/RentAgreement.js';
import { REPORTS } from './reportReads.js';
import { ownedTasksFilter } from '../utils/taskScope.js';
import { getAdminId } from '../utils/access.js';

// Read-only lists the assistant shows as selectable buttons when the user asks for a list in order to choose. The names come from the
// database with the same scoping as the reports (a Manager only sees assigned branches; Admin-only topics stay Admin-only). No model call,
// no ids are sent: the button text is the exact name, and choosing it sends that name as the user's own message.
const CAP = 60;
export const CHOICE_LISTS = {
  license_types: { title: 'סוגי אישורים', adminOnly: false },
  branches: { title: 'סניפים', adminOnly: false },
  authorities: { title: 'רשויות וגופים משלמים', adminOnly: true },
  suppliers: { title: 'ספקים', adminOnly: true },
  users: { title: 'משתמשים', adminOnly: true },
  tasks: { title: 'המשימות הפתוחות שלכם', adminOnly: false },
  agreements: { title: 'הסכמי שכירות פעילים', adminOnly: true },
  reports: { title: 'הדוחות שאפשר להפיק', adminOnly: false },
};
const uniqSorted = (names) => [...new Set(names.map((n) => String(n || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'he'));

export const loadChoices = async (user, list) => {
  const def = CHOICE_LISTS[list]; if (!def) return null;
  if (def.adminOnly && user.role !== 'Admin') return { forbidden: true };
  const adminId = getAdminId(user); let names = [];
  const branchScope = user.role === 'Admin' ? { adminId } : { adminId, _id: { $in: user.accessibleBranches || [] } };
  if (list === 'branches') names = (await Branch.find({ ...branchScope, kind: { $ne: 'property' } }).select('name').lean()).map((b) => b.name);
  else if (list === 'license_types') {
    const q = { adminId, active: { $ne: false } };
    if (user.role !== 'Admin') q.$or = [{ branchId: null }, { branchId: { $in: user.accessibleBranches || [] } }];
    names = (await LicenseType.find(q).select('name').lean()).map((t) => t.name);
  } else if (list === 'authorities') names = (await Authority.find({ adminId }).select('name').lean()).map((a) => a.name);
  else if (list === 'suppliers') names = (await Supplier.find({ adminId, archived: { $ne: true } }).select('name').lean()).map((s) => s.name);
  else if (list === 'users') names = (await User.find({ $or: [{ _id: adminId }, { adminId }] }).select('name').lean()).map((u) => u.name);
  else if (list === 'tasks') names = (await Task.find({ adminId, ...ownedTasksFilter(user._id), status: { $ne: 'Done' } }).select('title').lean()).map((t) => t.title);
  else if (list === 'agreements') { const ags = await RentAgreement.find({ adminId, status: 'Active' }).select('branchName authorityName').lean(); names = ags.map((a) => [a.branchName, a.authorityName].filter(Boolean).join(' · ')); }
  else if (list === 'reports') names = Object.values(REPORTS).filter((r) => user.role === 'Admin' || !r.adminOnly).map((r) => r.title);
  const all = uniqSorted(names);
  return { list, title: def.title, items: all.slice(0, CAP), total: all.length, capped: all.length > CAP };
};

export const createChoiceListsRouter = () => {
  const router = express.Router();
  router.get('/choices', asyncHandler(protect), requireAiAccess, [query('list').isIn(Object.keys(CHOICE_LISTS)), handleValidation], asyncHandler(async (req, res) => {
    const out = await loadChoices(req.user, String(req.query.list));
    if (out?.forbidden) return res.status(403).json({ message: 'הרשימה הזו זמינה למנהלים בלבד.' });
    res.json(out);
  }));
  return router;
};
